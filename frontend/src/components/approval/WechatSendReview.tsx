import { MessageSquareText, UserRound } from "lucide-react";
import { wechatMessage } from "../../features/software/wechatAction";
import "./wechatSendReview.css";

export default function WechatSendReview({ args }: { args: Record<string, unknown> }) {
  const message = wechatMessage(args);
  if (!message) return <p role="alert" className="wechat-review-missing">缺少明确的收件人或消息正文，无法确认发送。请拒绝本次请求后重新说明。</p>;
  return <section className="wechat-send-review" aria-label="微信发送内容">
    {args.current_only === true && <p>仅限当前打开的微信会话，可能是群聊。切换聊天后本次确认失效。</p>}
    <dl>
      <dt><UserRound size={14} aria-hidden="true"/>收件人</dt>
      <dd className="wechat-recipient" dir="auto">{message.recipient}</dd>
      <dt><MessageSquareText size={14} aria-hidden="true"/>消息正文</dt>
      <dd className="wechat-body" dir="auto">{message.value}</dd>
    </dl>
    <p>仅发送这一条。确认后会切到微信，请暂时松开鼠标和按键。遇到不同草稿会停止。</p>
    <p>仅在本机核对收件人和新消息，必要时检查对应气泡的颜色。不保存截图，不开启长期许可或后台监管。</p>
  </section>;
}
