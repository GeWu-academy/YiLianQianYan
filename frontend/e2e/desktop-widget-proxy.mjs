import { once } from "node:events";
import { createServer, request } from "node:http";

// Applied before the first WebView starts. Every API request, including one
// using the built-in default origin, terminates at the fixture's own server.
export async function openWidgetProxy(port,report) {
  report.isolatedApi={port,defaultOriginRequests:0,fixtureOriginRequests:0};
  let pagePort;
  const proxy=createServer((req,res)=>{
    let url;
    try { url=new URL(req.url); } catch { res.writeHead(400).end(); return; }
    const targetPort=pagePort && url.origin==="http://127.0.0.1:"+pagePort?pagePort:port;
    if (targetPort===pagePort) report.isolatedApi.previewFixtureRequests=(report.isolatedApi.previewFixtureRequests??0)+1;
    else if (url.origin==="http://127.0.0.1:9420") report.isolatedApi.defaultOriginRequests++;
    else if (url.origin==="http://127.0.0.1:"+port) report.isolatedApi.fixtureOriginRequests++;
    else {res.writeHead(403).end();return;}
    const upstream=request({
      hostname:"127.0.0.1",port:targetPort,path:url.pathname+url.search,method:req.method,
      headers:{...req.headers,host:"127.0.0.1:"+targetPort},
    },incoming=>{res.writeHead(incoming.statusCode,incoming.headers);incoming.pipe(res);});
    upstream.on("error",()=>{if(!res.headersSent)res.writeHead(502);res.end();});
    req.pipe(upstream);
  });
  proxy.listen(0,"127.0.0.1");
  await once(proxy,"listening");
  const args=`--proxy-server=http://127.0.0.1:${proxy.address().port} --proxy-bypass-list=<-loopback>;*.localhost --remote-debugging-port=`;
  return {args,allowPreviewFixture(server){pagePort=server.address().port;},close(){proxy.closeAllConnections();proxy.close();}};
}
