import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  MarkerType,
  Panel as FlowPanel,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useStore,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { CanvasNodeLayout, CanvasViewport, CanvasView } from "../../../api/taskWorld";
import {
  buildAutoLayout,
  type TaskGraphCanvasEdge,
  type TaskGraphCanvasNode,
  type TaskGraphProjection,
} from "../taskGraphProjection";
import TaskNode from "./TaskNode";
import { reconcileCanvasNodes } from "./model/reconcileCanvasNodes";
import { canvasCameraCommand, initialCanvasViewport, type CanvasCameraEvent } from "./model/canvasViewport";
import TaskExecutionTrail from "../TaskExecutionTrail";
import { X } from "lucide-react";
import StudioToolbar from "./StudioToolbar";
import { EntryNodesContext } from "./nodePresentation";

interface TaskWorldCanvasProps {
  projection: TaskGraphProjection;
  view: CanvasView | null;
  focusedNodeId: string | null;
  onFocusNode: (nodeId: string) => void;
  onLayoutSave: (layouts: CanvasNodeLayout[]) => void;
  onViewportChange: (viewport: CanvasViewport) => void;
  onSelectionChange: (nodeIds: string[]) => void;
  onConnect: (connection: Connection) => void;
  onDeleteNodes: (nodes: TaskGraphCanvasNode[]) => void;
  onDeleteEdges: (edges: TaskGraphCanvasEdge[]) => void;
  semanticLocked?: boolean;
  trailOpen: boolean;
  onCloseTrail: () => void;
  createdNode?: string;
  onAddNode: () => void;
  onAddCapability?: () => void;
  canAddNode: boolean;
  onRunSelected: () => void;
  canRunSelected: boolean;
  runLabel: string;
}

export default function TaskWorldCanvas(props: TaskWorldCanvasProps) {
  return (
    <ReactFlowProvider key={props.projection.graphId}>
      <TaskWorldCanvasSurface {...props} />
    </ReactFlowProvider>
  );
}

function TaskWorldCanvasSurface({
  projection,
  view,
  focusedNodeId,
  onFocusNode,
  onLayoutSave,
  onViewportChange,
  onSelectionChange,
  onConnect,
  onDeleteNodes,
  onDeleteEdges,
  semanticLocked = false,
  createdNode, trailOpen, onCloseTrail, onAddNode, onAddCapability, canAddNode, onRunSelected, canRunSelected, runLabel,
}: TaskWorldCanvasProps) {
  const incomingEdges = useMemo(() => {
    const hidden = new Set(view?.groups.filter((group) => group.collapsed).flatMap((group) => group.node_ids));
    return projection.edges.map((edge) => ({
      id: `${edge.from}->${edge.to}`, source: edge.from, target: edge.to,
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      type: "bezier", hidden: hidden.has(edge.from) || hidden.has(edge.to),
    }));
  }, [projection.edges, view?.groups]);
  const [nodes, setNodes] = useState<TaskGraphCanvasNode[]>(() => reconcileCanvasNodes([], projection, view, { focusedNodeId }));
  const [edges, setEdges] = useState<TaskGraphCanvasEdge[]>(incomingEdges);
  const [initialViewport] = useState(() => initialCanvasViewport(view?.viewport));
  const { fitView, zoomTo, getNode } = useReactFlow<TaskGraphCanvasNode, TaskGraphCanvasEdge>();

  useEffect(() => {
    setNodes((current) => reconcileCanvasNodes(current, projection, view, { focusedNodeId }));
  }, [projection, view, focusedNodeId]);

  useEffect(() => {
    setEdges((current) => incomingEdges.map((edge) => ({ ...current.find((item) => item.id === edge.id), ...edge })));
  }, [incomingEdges]);

  const outside = useStore(({width,height,transform:[x,y,zoom]})=>{
    if(!width || !height || !nodes.some(n=>!n.hidden))return false;
    return !nodes.some(n=>!n.hidden && x+n.position.x*zoom<width && y+n.position.y*zoom<height &&
      x+(n.position.x+(n.width??240))*zoom>0 && y+(n.position.y+(n.height??128))*zoom>0);
  });
  const moveCamera = useCallback((event: CanvasCameraEvent) => {
    if (event.type === "locate" && (!getNode(event.nodeId) || getNode(event.nodeId)?.hidden)) return;
    const command = canvasCameraCommand(event);
    if (command?.kind === "fit") void fitView({maxZoom:1.25,...command.options});
    if (command?.kind === "zoom") void zoomTo(command.zoom);
  }, [fitView, getNode, zoomTo]);

  const located = useRef<string>();
  useEffect(()=>{
    if(!createdNode || located.current===createdNode || !nodes.some(n=>n.id===createdNode))return;
    const frame=requestAnimationFrame(()=>{
      if(!getNode(createdNode))return;
      located.current=createdNode;
      moveCamera({type:"locate",nodeId:createdNode});
    });
    return ()=>cancelAnimationFrame(frame);
  },[nodes,createdNode,getNode,moveCamera]);

  const selectFromTrail = useCallback((nodeId: string) => {
    setNodes((current) => current.map((node) => node.selected === (node.id === nodeId)
      ? node : { ...node, selected: node.id === nodeId }));
    onFocusNode(nodeId);
  }, [onFocusNode]);
  const locateNode = useCallback((nodeId: string) => moveCamera({ type: "locate", nodeId }), [moveCamera]);
  const autoLayout = useCallback(() => {
    const layouts = buildAutoLayout(projection);
    setNodes((current) => reconcileCanvasNodes(current, projection, view, { focusedNodeId, layouts }));
    onLayoutSave(layouts);
  }, [focusedNodeId, onLayoutSave, projection, view]);
  const handleNodeClick = useCallback((_event: React.MouseEvent, node: TaskGraphCanvasNode) => onFocusNode(node.id), [onFocusNode]);
  const handleSelectionChange = useCallback(({ nodes: selectedNodes }: { nodes: TaskGraphCanvasNode[] }) => {
    onSelectionChange(selectedNodes.map((node) => node.id));
  }, [onSelectionChange]);

  const handleNodesChange = useCallback((changes: NodeChange<TaskGraphCanvasNode>[]) => {
    const allowed = semanticLocked ? changes.filter((change) => change.type !== "remove") : changes;
    setNodes((current) => applyNodeChanges(allowed, current));
  }, [semanticLocked]);

  const handleEdgesChange = useCallback((changes: EdgeChange[]) => {
    const allowed = semanticLocked ? changes.filter((change) => change.type !== "remove") : changes;
    setEdges((current) => applyEdgeChanges(allowed, current));
  }, [semanticLocked]);

  const handleNodeDragStop = useCallback(
    (_event: MouseEvent | TouchEvent, _node: TaskGraphCanvasNode, draggedNodes: TaskGraphCanvasNode[]) => {
      onLayoutSave(
        draggedNodes.map((node) => ({
          node_id: node.id,
          x: node.position.x,
          y: node.position.y,
          width: node.width || 240,
          height: node.height || 128,
        })),
      );
    },
    [onLayoutSave],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
      onViewportChange({ x: viewport.x, y: viewport.y, zoom: viewport.zoom });
    },
    [onViewportChange],
  );

  const entryNodes = useMemo(() => new Set(projection.nodes.filter(node => !projection.edges.some(edge => edge.to === node.id)).map(node => node.id)), [projection.nodes, projection.edges]);
  return (
    <EntryNodesContext.Provider value={entryNodes}>
    <section id="studio-trail" className="studio-panel studio-trail" hidden={!trailOpen} aria-label="执行轨迹面板">
    <div className="studio-panel-heading"><h2>执行轨迹</h2><button type="button" aria-label="关闭执行轨迹" onClick={onCloseTrail}><X size={16}/></button></div>
    <TaskExecutionTrail projection={projection} focusedNodeId={focusedNodeId} onFocus={selectFromTrail} onLocate={locateNode} />
    </section>
    <div className="task-world-canvas" data-testid="task-world-canvas">
      <ReactFlow<TaskGraphCanvasNode, TaskGraphCanvasEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onNodeClick={handleNodeClick}
        onConnect={semanticLocked ? undefined : onConnect}
        onNodeDragStop={handleNodeDragStop}
        onMoveEnd={handleMoveEnd}
        onSelectionChange={handleSelectionChange}
        onNodesDelete={onDeleteNodes}
        onEdgesDelete={onDeleteEdges}
        defaultViewport={initialViewport}
        autoPanOnNodeFocus={false}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        selectNodesOnDrag
        deleteKeyCode={semanticLocked ? null : DELETE_KEYS}
        multiSelectionKeyCode={MULTI_SELECT_KEYS}
        minZoom={0.1}
        maxZoom={4}
        nodesConnectable={!semanticLocked}
        nodesDraggable
        elementsSelectable
        aria-label="无限任务画布"
      >
        <Background gap={24} size={1} color="var(--task-world-grid)" />
        {outside && <FlowPanel position="top-center" className="studio-start">
          <strong>任务节点在视野外</strong><p>保留当前布局，移回任务所在位置。</p>
          <button type="button" onClick={()=>moveCamera({type:"fit-all"})}>找回全部节点</button>
        </FlowPanel>}
        {!nodes.length && <FlowPanel position="top-center" className="studio-start">
          <strong>从第一个任务开始</strong>
          <p>写下要做的事，再把任务连起来。</p>
          <button type="button" disabled={!canAddNode} onClick={onAddNode}>＋ 新建第一个任务</button>
          {onAddCapability && <button type="button" disabled={!canAddNode} onClick={onAddCapability}>选用已有能力</button>}
        </FlowPanel>}
        {!!nodes.length && nodes.every(node=>node.hidden) && <FlowPanel position="top-center" className="studio-start">
          <strong>所有节点均已折叠</strong><p>在分组面板展开对应分组。</p>
        </FlowPanel>}
        {semanticLocked && <FlowPanel position="top-center" className="studio-lock" role="status">正在执行任务，运行结束后可编辑节点。</FlowPanel>}
        <FlowPanel position="bottom-left" className="studio-flow-tools">
          <StudioToolbar onFit={()=>moveCamera({type:"fit-all"})} onReset={()=>moveCamera({type:"zoom-100"})} onLayout={autoLayout} onAdd={onAddNode} onAddCapability={onAddCapability} onRun={onRunSelected} canAdd={canAddNode} canRun={canRunSelected} runLabel={runLabel}/>
        </FlowPanel>
      </ReactFlow>
    </div>
    </EntryNodesContext.Provider>
  );
}

const NODE_TYPES = { "task-world": TaskNode };
// ReactFlow's useKeyPress subscribes by array identity. Keep listeners intact
// while projection/selection updates occur between keydown and keyup.
const DELETE_KEYS = ["Backspace", "Delete"];
const MULTI_SELECT_KEYS = ["Control", "Meta"];
