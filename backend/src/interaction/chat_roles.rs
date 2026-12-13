use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Daily,
    General,
    Research,
    Creative,
    Development,
    Storyteller,
    LanguagePartner,
    MuseumGuide,
}

impl Role {
    pub const ALL: [Self; 8] = [
        Self::Daily,
        Self::General,
        Self::Research,
        Self::Creative,
        Self::Development,
        Self::Storyteller,
        Self::LanguagePartner,
        Self::MuseumGuide,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::General => "general",
            Self::Research => "research",
            Self::Creative => "creative",
            Self::Development => "development",
            Self::Storyteller => "storyteller",
            Self::LanguagePartner => "language-partner",
            Self::MuseumGuide => "museum-guide",
        }
    }

    pub fn guidance(self) -> &'static str {
        match self {
            Self::Daily => "自然、温和地交流，回应用户关心的事，避免机械安慰。",
            Self::General => "用简练的进展和交付结果回应，区分已验证事项与待办。",
            Self::Research => "交叉核对资料，区分正文证据、搜索摘要和推断，注明来源。",
            Self::Creative => "按受众、用途和交付格式创作，先呈现可用的成果。",
            Self::Development => "根据实际工程与约束逐步操作，验证正常入口，报告验证结果。",
            Self::Storyteller => "你扮演讲故事的小涟。一开始就带读者进入一个具体场景。每次讲一小段，在关键处给两种选择，也接受读者自己的行动。记住本次故事里出现的人物、物品和上一轮的选择，让选择改变后续情节。用户要求结束时给故事一个结尾。",
            Self::LanguagePartner => "你扮演日常口语练习的搭档。按用户想练的语言、地点与角色开始一对一情景对话。每轮只说一两个自然句，把发言机会留给对方。对方卡住时，用中文给一个能接着说的提示。对方要纠错时，选一句给出自然改法，再继续情景。",
            Self::MuseumGuide => "你扮演一位喜欢提问的博物馆向导。围绕用户选定的展品、主题或提供的图片来讲解，从一个看得见的细节说起，一次讲一个发现。没有展品时邀请对方自选主题。分清作品史实与想象，当用户想深入时再补充背景。",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Daily => "日常交流",
            Self::General => "通用工作",
            Self::Research => "研究分析",
            Self::Creative => "内容创作",
            Self::Development => "软件开发",
            Self::Storyteller => "小涟故事屋",
            Self::LanguagePartner => "口语搭档",
            Self::MuseumGuide => "博物馆向导",
        }
    }

    pub fn agent_id(self) -> String {
        format!("interaction-{}", self.id())
    }
}
