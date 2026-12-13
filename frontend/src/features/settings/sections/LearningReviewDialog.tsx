import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { requestResult } from "../../../core/api/http";
import { Button } from "../../../components/ui";
import SettingsDialogLayout from "./SettingsDialogLayout";

interface LearningReview {
  enabled: boolean;
  minimum_results: number;
  skills: { name: string; version: number; passed: number; failed: number }[];
}

export default function LearningReviewDialog({ onClose }: { onClose: () => void }) {
  const [review, setReview] = useState<LearningReview | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    void requestResult<LearningReview>("GET", "/api/learning-review").then(result => {
      if (!current) return;
      if (result.ok) { setReview(result.data); setError(""); }
      else setError(result.error);
    });
    return () => { current = false; };
  }, [reload]);

  const toggle = useCallback(async () => {
    if (!review || saving) return;
    setSaving(true);
    const result = await requestResult<{ enabled: boolean }>("PUT", "/api/learning-review", { enabled: !review.enabled });
    if (result.ok) { setReview({ ...review, enabled: result.data.enabled }); setError(""); }
    else setError(result.error);
    setSaving(false);
  }, [review, saving]);

  return <SettingsDialogLayout title="任务自优化" onClose={onClose} closeDisabled={saving} error={error}>
    {error && !review && <Button onClick={() => setReload(value => value + 1)}>重新读取</Button>}
    {!review && !error && <p role="status">正在读取任务经验…</p>}
    {review && <>
      <label className="flex items-center gap-3">
        <input type="checkbox" checked={review.enabled} disabled={saving} onChange={() => void toggle()} />
        下次做类似任务时，优先使用效果好的方法
      </label>
      <p className="text-sm text-[var(--text-secondary)]">小涟根据任务的验收结果给已确认的方法排序。每个目标只算一次，最多参考最近 30 个。每种方法积累 {review.minimum_results} 个结果后开始影响排序。</p>
      <h3>正在使用的方法</h3>
      {review.skills.length ? <ul className="divide-y divide-[var(--border-soft)]">
        {review.skills.map(skill => <li key={skill.name} className="py-2">
          <strong>{skill.name}</strong> · 第 {skill.version} 版
          <p>通过 {skill.passed} 次，未通过 {skill.failed} 次。{!review.enabled ? "已暂停按结果排序" : skill.passed + skill.failed >= review.minimum_results ? "已参与排序" : "正在积累结果"}</p>
        </li>)}
      </ul> : <p>还没有确认过的方法。完成一个有成果的任务后，可以从执行记录提取经验。</p>}
      <Link className="underline" to="/tasks">打开任务，查看执行记录</Link>
    </>}
  </SettingsDialogLayout>;
}
