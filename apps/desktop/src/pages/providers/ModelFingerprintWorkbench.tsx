import { Alert, Button, Card, Checkbox, Descriptions, Divider, List, Modal, Popconfirm, Progress, Space, Spin, Tag, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import type { Translate } from "../../i18n";
import {
  detectOfficialAccountModelFingerprint,
  detectProviderModelFingerprint,
} from "../../api/backend";
import type {
  ModelFingerprintReport,
  ModelFingerprintRun,
  ModelFingerprintTarget,
  Provider,
} from "../../types";
import {
  fingerprintTargetKey,
  supportsFingerprintTarget,
} from "./modelFingerprint";

interface ModelFingerprintWorkbenchProps {
  open: boolean;
  initialTargets: ModelFingerprintTarget[];
  availableTargets: ModelFingerprintTarget[];
  providers: Provider[];
  t: Translate;
  onClose: () => void;
}

function sampleLabel(state: ModelFingerprintReport["samples"][number]["state"], t: Translate) {
  if (state === "complete" || state === "truncated") return t("providers.fingerprint.sampleDone");
  if (state === "failed") return t("providers.fingerprint.sampleFailed");
  return t("providers.fingerprint.samplePending");
}

function percent(value: number | null) {
  return value === null ? "--" : `${(value * 100).toFixed(1)}%`;
}

function completedSamples(report?: ModelFingerprintReport) {
  return report?.samples.filter(sample => sample.state === "complete" || sample.state === "truncated").length ?? 0;
}

function targetLabel(target: ModelFingerprintTarget) {
  return `${target.name} · ${target.model}`;
}

function runColor(status: ModelFingerprintRun["status"]) {
  if (status === "complete") return "success";
  if (status === "error") return "error";
  if (status === "unsupported") return "warning";
  return "default";
}

function FingerprintRunCard({ run, t, onRetry }: {
  run: ModelFingerprintRun;
  t: Translate;
  onRetry: () => void;
}) {
  const { target, report } = run;
  const analysis = report?.analysis;
  const completed = completedSamples(report);
  return (
    <Card size="small" title={target.name} extra={<Tag color={runColor(run.status)}>{target.model}</Tag>}
      actions={run.status === "error" || run.status === "complete"
        ? [<Button key="retry" type="link" onClick={onRetry}>{t("providers.fingerprint.retry")}</Button>]
        : undefined}>
      <Descriptions size="small" column={1}>
        <Descriptions.Item label={t("providers.fingerprint.provider")}>
          {target.kind === "official" ? t("table.official") : target.name}
        </Descriptions.Item>
        <Descriptions.Item label={t("providers.fingerprint.model")}>{target.model}</Descriptions.Item>
      </Descriptions>
      {run.status === "unsupported" && (
        <Alert type="info" showIcon message={t("providers.fingerprint.unavailable")}
          description={t("providers.fingerprint.noResult")} />
      )}
      {run.error && <Alert type="error" showIcon message={t("providers.connectivity.error")} description={run.error} />}
      {report && <Space direction="vertical" style={{ width: "100%" }}>
        {report.error && <Alert type="warning" showIcon message={t("providers.fingerprint.noResult")} description={report.error} />}
        <div>
          <Typography.Text strong>{t("providers.fingerprint.samples")}</Typography.Text>
          <Progress percent={Math.round((completed / 3) * 100)} format={() => `${completed}/3`} />
          <List size="small" dataSource={report.samples} renderItem={(sample, index) => (
            <List.Item>
              <Space>
                <Tag color={sample.state === "failed" ? "error" : sample.state === "complete" || sample.state === "truncated" ? "success" : "default"}>
                  {index + 1}. {sampleLabel(sample.state, t)}
                </Tag>
                <span>{sample.count}/{sample.expectedCount}</span>
                {sample.error && <Typography.Text type="danger">{sample.error}</Typography.Text>}
              </Space>
            </List.Item>
          )} />
        </div>
        {analysis ? <Descriptions size="small" column={1}>
          <Descriptions.Item label={t("providers.fingerprint.prediction")}>
            {analysis.predictionName || analysis.prediction}
          </Descriptions.Item>
          <Descriptions.Item label={t("providers.fingerprint.family")}>
            {analysis.familyPredictionName || analysis.familyPrediction}
          </Descriptions.Item>
          <Descriptions.Item label={t("providers.fingerprint.confidence")}>
            {percent(analysis.probability)}
          </Descriptions.Item>
          <Descriptions.Item label={t("providers.fingerprint.evidence")}>
            {analysis.evidenceLabel} {analysis.evidenceReason}
          </Descriptions.Item>
        </Descriptions> : <Alert type="info" showIcon message={t("providers.fingerprint.unavailable")}
          description={t("providers.fingerprint.noResult")} />}
        {analysis && analysis.candidates.length > 0 && <div>
          <Typography.Text strong>{t("providers.fingerprint.candidates")}</Typography.Text>
          <List size="small" dataSource={analysis.candidates.slice(0, 5)} renderItem={candidate => (
            <List.Item>
              <Space direction="vertical" size={0} style={{ width: "100%" }}>
                <Space>
                  <Typography.Text strong>{candidate.displayName || candidate.model}</Typography.Text>
                  <Tag>{candidate.familyName || candidate.family}</Tag>
                </Space>
                <Typography.Text type="secondary">
                  {candidate.model} · {t("providers.fingerprint.candidateScore", {
                    score: candidate.score.toFixed(3),
                    probability: percent(candidate.probability),
                  })}
                </Typography.Text>
              </Space>
            </List.Item>
          )} />
        </div>}
        <Typography.Text type="secondary">{t("providers.fingerprint.referenceHint")}</Typography.Text>
      </Space>}
    </Card>
  );
}

export function ModelFingerprintWorkbench({
  open,
  initialTargets,
  availableTargets,
  providers,
  t,
  onClose,
}: ModelFingerprintWorkbenchProps) {
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [runs, setRuns] = useState<ModelFingerprintRun[]>([]);
  const [running, setRunning] = useState(false);

  const targetsByKey = useMemo(() => new Map(availableTargets.map(target => [fingerprintTargetKey(target), target])), [availableTargets]);
  const selectedTargets = selectedKeys.map(key => targetsByKey.get(key)).filter((target): target is ModelFingerprintTarget => Boolean(target));
  const runnableSelectedTargets = selectedTargets.filter(target => supportsFingerprintTarget(target, providers));

  useEffect(() => {
    if (!open) {
      setSelectedKeys([]);
      setRuns([]);
      setRunning(false);
      return;
    }
    const initialKeys = initialTargets.map(fingerprintTargetKey);
    setSelectedKeys(initialKeys.filter(key => targetsByKey.has(key)));
    setRuns([]);
  }, [initialTargets, open, targetsByKey]);

  const updateRun = (key: string, update: Partial<ModelFingerprintRun>) => {
    setRuns(current => current.map(run => fingerprintTargetKey(run.target) === key ? { ...run, ...update } : run));
  };

  const runTarget = async (target: ModelFingerprintTarget) => {
    const key = fingerprintTargetKey(target);
    updateRun(key, { status: "running", error: undefined, report: undefined });
    try {
      if (!supportsFingerprintTarget(target, providers)) {
        updateRun(key, { status: "unsupported" });
        return;
      }
      // Keep the target-specific IPC calls here so the selected account or Provider is
      // explicit and the active conversation/account is never implicitly reused.
      const report = target.kind === "official"
        ? await detectOfficialAccountModelFingerprint(target.id, target.model)
        : await detectProviderModelFingerprint(target.id);
      updateRun(key, { status: "complete", report });
    } catch (error) {
      updateRun(key, { status: "error", error: String(error).replace(/^Error:\s*/, "") });
    }
  };

  const runTargets = async (targets: ModelFingerprintTarget[]) => {
    if (running || !targets.length) return;
    const nextRuns = targets.map(target => ({ target, status: "idle" as const }));
    setRuns(current => {
      const next = [...current];
      for (const run of nextRuns) {
        const existing = next.findIndex(entry => fingerprintTargetKey(entry.target) === fingerprintTargetKey(run.target));
        if (existing >= 0) next[existing] = run;
        else next.push(run);
      }
      return next;
    });
    setRunning(true);
    try {
      for (const target of targets) await runTarget(target);
    } finally {
      setRunning(false);
    }
  };

  const retry = (target: ModelFingerprintTarget) => void runTargets([target]);
  const hasResults = runs.length > 0;
  const selectedUnsupported = selectedTargets.length > 0 && !runnableSelectedTargets.length;
  return (
    <Modal open={open} title={t("providers.fingerprint.title")} onCancel={onClose} destroyOnClose width={900}
      footer={[
        <Button key="close" onClick={onClose} disabled={running}>{t("providers.fingerprint.close")}</Button>,
        <Popconfirm key="start-confirm" title={t("providers.fingerprint.warning")}
          okText={t("providers.fingerprint.start")} cancelText={t("providers.fingerprint.close")}
          onConfirm={() => void runTargets(selectedTargets)}>
          <Button type="primary" loading={running}
            disabled={running || !runnableSelectedTargets.length || selectedUnsupported}>
            {hasResults ? t("providers.fingerprint.retry") : t("providers.fingerprint.start")}
          </Button>
        </Popconfirm>,
      ]}>
      <Space direction="vertical" style={{ width: "100%" }}>
        {availableTargets.length > 0 && <div>
          <Typography.Text strong>{t("providers.fingerprint.provider")}</Typography.Text>
          <Space direction="vertical" style={{ width: "100%", marginTop: 8 }}>
            {availableTargets.map(target => {
              const key = fingerprintTargetKey(target);
              return <Checkbox key={key} checked={selectedKeys.includes(key)} disabled={running}
                onChange={event => setSelectedKeys(current => event.target.checked
                  ? [...new Set([...current, key])]
                  : current.filter(value => value !== key))}>
                {targetLabel(target)}
              </Checkbox>;
            })}
          </Space>
        </div>}
        {runnableSelectedTargets.length > 0 && <Alert type="warning" showIcon message={t("providers.fingerprint.warning")} />}
        {selectedUnsupported && <Alert type="info" showIcon message={t("providers.fingerprint.unavailable")}
          description={t("providers.fingerprint.noResult")} />}
        {running && <Space><Spin size="small" />{t("providers.fingerprint.running")}</Space>}
        {runs.length > 0 && <>
          <Divider orientation="left">{t("providers.fingerprint.result")}</Divider>
          <List grid={{ gutter: 16, column: runs.length > 1 ? 2 : 1 }} dataSource={runs}
            renderItem={run => <List.Item><FingerprintRunCard run={run} t={t}
              onRetry={() => retry(run.target)} /></List.Item>} />
        </>}
      </Space>
    </Modal>
  );
}

/** Backwards-compatible name for callers that still import the single-provider modal. */
export const ModelFingerprintModal = ModelFingerprintWorkbench;
