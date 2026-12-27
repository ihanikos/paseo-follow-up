import { useEffect, useState, useSyncExternalStore } from "react";
import { SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useRoutedRpc as useRpc } from "./fleet";
import { Field } from "./field";
import { Button, SubmitScope, errorText, type Theme } from "./kit";
import { FeatureSwitch, useFeature } from "./features";
import { Lined, MoreRow, SubRow, SwitchRow } from "./settings-rows";
import { useText } from "./i18n";
import { pushToast } from "./toast-store";
import { displayValues, publishDisplay, subscribeDisplay } from "./display-store";
import { displayRpc, writeDisplay, type DisplayClient } from "../shared/display";
import { DECISION_ORDER, QUEUES, TRIAGE_DEFAULTS, TRIAGE_LABELS_MAX, TRIAGE_REPOS_MAX, triageSettingsOf, type Decision, type TriageSettings } from "../shared/issue-triage";

/**
 * Settings → Pull requests → Issue triage (docs/prs.md#issues): the feature's one switch (off by default, invariant
 * 1012), then the tab's settings, in one closed row while it is off: repositories, what the queue holds, label filter, which decision buttons
 * show and look-alikes. Saved per developer in Display `issue_triage` (set_display takes it), so every device and
 * agent reads the same.
 */
export function IssueTriageSettings({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const c = theme.colors;
  const saved = useSyncExternalStore(subscribeDisplay, () => displayValues()?.issue_triage, () => undefined);
  const s = triageSettingsOf(saved);
  const read = useRpc(displayRpc.read); const write = useRpc(displayRpc.write);
  const save = (patch: Partial<TriageSettings>) => {
    const next = { ...s, ...patch };
    const now = displayValues();
    if (now) publishDisplay({ ...now, issue_triage: next });
    const client: DisplayClient = { rpc: (contract, input) => (contract as unknown) === displayRpc.read ? read(input as never) : write(input as never) };
    // Refused: what this changed goes back to what is saved.
    const refused = (why: string) => {
      pushToast("error", tr("issues.settings.saveFailed", { why }));
      const held = displayValues();
      if (held) publishDisplay({ ...held, issue_triage: { ...triageSettingsOf(held.issue_triage), ...Object.fromEntries(Object.keys(patch).map(k => [k, s[k as keyof TriageSettings]])) } });
    };
    void writeDisplay(client, values => ({ issue_triage: { ...triageSettingsOf(values.issue_triage), ...patch } })).then(ok => { if (!ok) refused(""); }, e => refused(errorText(e)));
  };
  const list = (v: string, max: number) => [...new Set(v.split(",").map(x => x.trim()).filter(Boolean))].slice(0, max);
  const [repos, setRepos] = useState(s.repos.join(", "));
  const [labels, setLabels] = useState(s.labels.join(", "));
  useEffect(() => { setRepos(s.repos.join(", ")); }, [s.repos.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLabels(s.labels.join(", ")); }, [s.labels.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const repoList = list(repos, TRIAGE_REPOS_MAX).filter(r => /^[^/\s]+\/[^/\s]+$/.test(r));
  const field = { flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 } as const;
  const look = { theme, compact };
  const textField = (label: string, value: string, set: (v: string) => void, placeholder: string, dirty: boolean, onSave: () => void) =>
    <SubmitScope enabled={dirty} onSubmit={onSave} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Field accessibilityLabel={label} value={value} onChangeText={set} placeholder={placeholder} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false} style={field} />
      {dirty && <Button {...look} kind="primary" shortcut title={tr("issues.settings.save")} onPress={onSave} />}
    </SubmitScope>;
  const toggle = (d: Decision, on: boolean) => {
    const next = DECISION_ORDER.filter(x => x === d ? on : s.decisions.includes(x));
    if (next.length) save({ decisions: next });
  };
  const NAMES: Record<Decision, string> = { mine: tr("issues.settings.button.mine"), duplicate: tr("issues.settings.button.duplicate"), not_planned: tr("issues.settings.button.not_planned"), completed: tr("issues.settings.button.completed"), agent: tr("issues.settings.button.agent") };
  // At least one button stays: the last one's switch holds.
  const button = (d: Decision) => ({ value: s.decisions.includes(d), disabled: s.decisions.length === 1 && s.decisions.includes(d), onChange: (v: boolean) => toggle(d, v) });

  const feature = useFeature("issues");
  return <>
    <FeatureSwitch id="issues" look={{ ...look, lead: true }} />
    <MoreRow {...look} sub id="issues.options" title={tr("issues.settings.options")} flat={feature.on && !feature.unread}
      changed={Object.entries(TRIAGE_DEFAULTS).filter(([k, v]) => JSON.stringify(s[k as keyof TriageSettings]) !== JSON.stringify(v)).length}>
    <SubRow {...look} label={tr("issues.settings.repos")} hint={tr("issues.settings.reposHint")} below={textField(tr("issues.settings.repos"), repos, setRepos, tr("issues.settings.reposPlaceholder"),
      repoList.join(",") !== s.repos.join(","), () => save({ repos: repoList }))} />
    <Lined {...look} sub><SettingsSelect<(typeof QUEUES)[number]> label={tr("issues.settings.queue")} value={s.queue}
      options={[{ value: "unassigned", label: tr("issues.settings.queueUnassigned") }, { value: "open", label: tr("issues.settings.queueOpen") }]} onValueChange={v => save({ queue: v })} /></Lined>
    <SubRow {...look} label={tr("issues.settings.labels")} hint={tr("issues.settings.labelsHint")} below={textField(tr("issues.settings.labels"), labels, setLabels, tr("issues.settings.labelsPlaceholder"),
      list(labels, TRIAGE_LABELS_MAX).join(",") !== s.labels.join(","), () => save({ labels: list(labels, TRIAGE_LABELS_MAX) }))} />
    <SwitchRow {...look} label={tr("issues.settings.lookalikes")} hint={tr("issues.settings.lookalikesHint")} value={s.lookalikes} onChange={v => save({ lookalikes: v })} />
    <MoreRow {...look} sub id="issues.buttons" title={`${tr("issues.settings.buttons")} · ${s.decisions.map(d => NAMES[d]).join(", ")}`} changed={DECISION_ORDER.length - s.decisions.length}>
      {/* One row each, with static labels, so Settings search reads every button's name (invariant 268). */}
      <SwitchRow {...look} label={tr("issues.settings.button.mine")} hint={tr("issues.tip.mine")} {...button("mine")} />
      <SwitchRow {...look} label={tr("issues.settings.button.duplicate")} hint={tr("issues.tip.duplicate")} {...button("duplicate")} />
      <SwitchRow {...look} label={tr("issues.settings.button.not_planned")} hint={tr("issues.tip.not_planned")} {...button("not_planned")} />
      <SwitchRow {...look} label={tr("issues.settings.button.completed")} hint={tr("issues.tip.completed")} {...button("completed")} />
      <SwitchRow {...look} label={tr("issues.settings.button.agent")} hint={tr("issues.tip.agent")} {...button("agent")} />
    </MoreRow>
    </MoreRow>
  </>;
}
