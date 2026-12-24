import {
  BookOpen, Braces, Bug, CalendarDays, ChefHat, Code2, Compass, FileText, GitCompare,
  GraduationCap, Lightbulb, ListChecks, Mail, Map, MessageCircle, Mic, NotebookPen, PenLine,
  Presentation, Search, Sparkles, Terminal, Timer, WandSparkles, type LucideIcon,
} from "lucide-react";

interface InspirationGroup {
  id: string;
  label: string;
  icon: LucideIcon;
  prompts: { icon: LucideIcon; title: string; text: string }[];
}

export const inspirations: InspirationGroup[] = [
  {
    id: "write", label: "写作", icon: PenLine,
    prompts: [
      { icon: NotebookPen, title: "把零散笔记整理成一篇周报", text: "把这些笔记整理成一篇周报，分成进展、遇到的问题和下周计划。保留具体数字，缺少的信息请先问我。\n【粘贴笔记】" },
      { icon: MessageCircle, title: "帮我把一条消息说得更得体", text: "帮我改写这条消息，保留原意，分别给我一个直接的版本和一个更委婉的版本。\n【粘贴原话】" },
      { icon: Lightbulb, title: "给我的故事写三个不同的开头", text: "围绕【一个人物或场景】，分别写一个悬疑、幽默和温暖的故事开头，每个不超过 100 字。" },
      { icon: Mail, title: "写一封简短的合作邀请", text: "我想邀请【对方和合作内容】。帮我写一封简短的邀请邮件，说明合作对双方的价值，结尾给出下一步建议。" },
      { icon: Mic, title: "准备一段一分钟的自我介绍", text: "根据我的经历，写一段适合面试的一分钟自我介绍。挑一个细节开场，语气自然。\n【经历和目标岗位】" },
      { icon: FileText, title: "帮我精简一篇长文", text: "把这篇文章缩短一半，保留核心观点和证据，最后列出删改理由。\n【粘贴文章】" },
    ],
  },
  {
    id: "plan", label: "计划", icon: CalendarDays,
    prompts: [
      { icon: Map, title: "规划一次不赶路的周末旅行", text: "我想去【目的地】玩两天。先问我预算和喜好，再按区域安排路线，每天留出能随意逛逛的时间。" },
      { icon: ListChecks, title: "把本周待办排个优先级", text: "根据截止日期和相互依赖关系，帮我安排这周的待办事项。标出今天最值得先做的一件事。\n【待办清单】" },
      { icon: GraduationCap, title: "为新技能制定七天入门计划", text: "我想学【技能】，每天有半小时。帮我安排七天的练习，最后一天做个小作品检验成果。" },
      { icon: ChefHat, title: "用冰箱里现有的食材安排晚餐", text: "冰箱里还有【现有食材】，请用它们搭配两套半小时内能做完的晚餐，尽量少洗锅。" },
      { icon: Timer, title: "把拖延很久的事拆成小步骤", text: "我总是拖着没做【这件事】，帮我找出卡点，给出一个五分钟内就能开始的小步骤。" },
      { icon: Presentation, title: "为项目展示安排演讲节奏", text: "我要用五分钟介绍【项目和听众】。请分配每一段的时间，给出开场、演示顺序和结尾。" },
    ],
  },
  {
    id: "explore", label: "探索", icon: Compass,
    prompts: [
      { icon: Lightbulb, title: "用生活中的例子讲懂一个概念", text: "请用日常生活中的例子解释【概念】，再指出类比哪里不够准确，最后出一道题让我试试。" },
      { icon: Sparkles, title: "来玩一局二十问猜谜游戏", text: "来玩二十问。我心里想一个【类别】里的东西，你每轮只能问一个可以用是或否回答的问题。开始吧！" },
      { icon: GitCompare, title: "站在两个相反立场讨论同一件事", text: "关于【话题】，请分别从支持和反对的立场给出最有力的理由，再指出双方共同的前提。" },
      { icon: BookOpen, title: "根据我的阅读口味推荐下一本书", text: "我最近喜欢读【书名】，先问我最喜欢其中的哪一点，再推荐三本风格各异的书，尽量别剧透。" },
      { icon: MessageCircle, title: "模拟一次真实的英语对话", text: "模拟【生活场景】里的英语对话。我们轮流说，每次只说一句，结束时帮我改进三处表达。" },
      { icon: WandSparkles, title: "和我接龙写一个奇幻故事", text: "让我们从【故事起点】开始接龙。你先写一段，再给我两个走向，我也可以自由续写。" },
    ],
  },
  {
    id: "code", label: "编程", icon: Code2,
    prompts: [
      { icon: Bug, title: "和我一起定位报错原因", text: "请帮我读这段报错，解释关键线索，并按优先级给出最小复现和排查步骤。\n【粘贴报错】" },
      { icon: Braces, title: "给一段函数补上测试用例", text: "请阅读这个函数，列出输入、预期输出和边界情况，再用相同语言写出单元测试。\n【粘贴函数】" },
      { icon: Search, title: "梳理当前项目的代码结构", text: "请只读查看当前项目的目录与入口，梳理【功能名称】的调用链，并给出适合新人的阅读顺序。" },
      { icon: Terminal, title: "写个脚本帮我处理重复工作", text: "我经常重复做【操作步骤】，请写一段 Python 脚本，带上示例输入和预期结果，只展示代码。" },
      { icon: GitCompare, title: "对比两种技术方案的取舍", text: "请根据【需求和备选方案】，比较实现复杂度、性能和维护成本，用一张表说明关键取舍。" },
      { icon: FileText, title: "给接口写一份调用示例", text: "请根据【接口定义】写一份简洁的使用说明，包括必填参数、成功响应、常见错误和本地调用示例。" },
    ],
  },
];
