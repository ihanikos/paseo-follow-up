import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { Icon, SettingsCard, SettingsSection, copyText } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoutedRpc } from "./fleet";
import { ScrollView } from "./keyboard";
import { Text } from "./text";
import { Field } from "./field";
import { FoldButton, useFold } from "./fold";
import { Button, SubmitScope, errorText, text, type Theme } from "./kit";
import { FeatureBody, FeatureSwitch, useFeature } from "./features";
import { useText } from "./i18n";
import { Spinner } from "./motion";
import { readable } from "./theme";
import { notice, pushToast } from "./toast-store";
import { openLinkQuietly } from "./open-link";
import { slackActRpc, slackStatusRpc, slackTokenRpc } from "../shared/contracts";
import type { SlackPaste, SlackStatus } from "../shared/channel";
import type { SlackBackoffReason } from "../shared/slack";
import { slackAppMade } from "../shared/slack-steps";
import { inTurn } from "./in-turn";

const KEY = ["follow-up", "slack-status"] as const;
/** While something is about to change by itself (connecting, waiting for the code), and while the line retries. */
const SOON_MS = 1_500, POLL_MS = 5_000;
/** The app's name saves by itself this long after the last key; the manifest and the link then come back with it. */
const NAME_SAVE_MS = 400;
/** A box is checked this long after its text stopped changing: at once after a paste, and never while a token is typed. */
const CHECK_MS = 350, CHECK_FROM = 12;

type Box = "app" | "bot";
type Tr = ReturnType<typeof useText>;

/** What Slack said when it refused the newest answer: the line is up, and nothing gets through. */
const undelivered = (s: SlackStatus) => typeof s.answer === "object" ? s.answer : null;

/** The status line's words: one state, from the line's own status (never a token). */
export function slackStatusLine(s: SlackStatus | null | undefined, tr: Tr): string {
  if (!s || !s.connected) return tr("slack.status.off");
  const team = s.team?.name ?? "Slack";
  if (s.transport.state === "unauthorized" || s.tokens.why) return tr("slack.status.unauthorized");
  if (s.transport.state === "connected") return s.user && !undelivered(s) ? tr("slack.done", { team }) : tr("slack.status.connected", { team });
  if (!s.transport.failures) return tr("slack.connecting", { team });
  const known = s.transport.reason as SlackBackoffReason | null | undefined;
  return tr("slack.status.backoff", { team, why: known ? tr(`slack.status.retry.${known}`) : s.transport.lastError ?? "", seconds: Math.max(1, Math.round((s.transport.retryInMs ?? 0) / 1_000)) });
}

/**
 * Settings → Agents → Slack (docs/channels.md#slack): the line's one switch, off by default (invariant 1110). On, it is
 * three steps on one card (create the app, paste its two tokens, send it a code), then one line with everything else
 * under Details. Off: nothing is read. The manifest, the links and the words for Slack's errors come with the status, so
 * none ships in the client.
 */
export function SlackSettings({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const on = useFeature("slack").on;
  const read = useRoutedRpc(slackStatusRpc); const act = useRoutedRpc(slackActRpc);
  const cache = useQueryClient();
  const status = useQuery({
    queryKey: KEY, enabled: on, staleTime: 0, retry: false, refetchOnWindowFocus: true,
    queryFn: () => read({}),
    refetchInterval: q => {
      const s = q.state.data as SlackStatus | undefined;
      if (!s?.connected) return false;
      if (s.code?.state === "open" || s.answer === "soon" || (!s.transport.failures && s.transport.state !== "connected" && s.transport.state !== "unauthorized")) return SOON_MS;
      return s.transport.state === "backoff" || s.aacVoice === null ? POLL_MS : false;
    },
  });
  const s = status.data ?? null;
  const change = useMutation({
    mutationFn: (input: Parameters<typeof act>[0]) => act(input),
    onSuccess: next => cache.setQueryData(KEY, next),
    onError: e => pushToast("error", tr("slack.saveFailed", { why: errorText(e) })),
  });
  const refused = !!s?.connected && (s.transport.state === "unauthorized" || !!s.tokens.why);
  const started = !!s && slackAppMade(s.tokens);
  const details = useFold("slack-details", false);
  const pad = { paddingHorizontal: compact ? 16 : 14, paddingVertical: 12, gap: 8 } as const;
  const kit: Kit = { theme, compact, t, tr };
  const tokens = s && <TokenBoxes kit={kit} s={s} broken={refused} />;
  const lost = s && !refused ? undelivered(s) : null;
  const tone = refused ? c.statusDanger : s?.transport.state === "connected" && !lost ? c.statusSuccess : s?.transport.failures || lost ? c.statusWarning : c.foregroundMuted;

  return <SettingsSection title={tr("slack.section")}>
    <FeatureSwitch id="slack" />
    <FeatureBody id="slack">
      {status.error && <SettingsCard><View style={pad}><Text style={[t.label, { color: readable(c.statusDanger, c) }]}>{tr("slack.readFailed", { why: errorText(status.error) })}</Text></View></SettingsCard>}
      {s && !s.connected && <SettingsCard testID="slack-steps">
        <Step kit={kit} n={1} title={tr(started ? "slack.setup.created" : "slack.setup.title")} hint={started ? null : tr("slack.setup.createHint")} state={started ? "done" : "now"}>
          {!started && s.setup && <CreateApp kit={kit} setup={s.setup} act={act} />}
        </Step>
        <Step kit={kit} n={2} title={tr("slack.setup.tokens")} hint={tr("slack.setup.tokensHint")} state="now">{tokens}</Step>
        <Step kit={kit} n={3} title={tr("slack.setup.you")} hint={tr("slack.setup.youLater")} state="later" />
      </SettingsCard>}
      {s?.connected && <SettingsCard testID="slack-connected">
        <View style={[pad, { flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center" }]}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: compact ? undefined : 1, minWidth: 0 }}>
            {!refused && !s.transport.failures && s.transport.state !== "connected" ? <Spinner color={c.foregroundMuted} size={14} label={slackStatusLine(s, tr)} />
              : <Icon name={refused || lost || s.transport.failures ? "TriangleAlert" : "CircleCheck"} size={16} color={readable(tone, c)} />}
            <Text style={[t.label, { flexShrink: 1 }]} testID="slack-status">{slackStatusLine(s, tr)}</Text>
          </View>
          {s.user && s.dmUrl && !refused && <Button theme={theme} compact={compact} icon="ExternalLink" title={tr("slack.openDm")} onPress={() => openLinkQuietly(s.dmUrl!)} testID="slack-open-dm" />}
        </View>
        {lost && <View style={pad} testID="slack-undelivered">
          <Text accessibilityRole="alert" style={[t.meta, { color: readable(c.statusWarning, c) }]}>{lost.problem}{lost.fix ? ` ${lost.fix}` : ""}</Text>
          {lost.fix && tokens}
        </View>}
        {refused ? <View style={pad}>{tokens}</View>
          : (!s.user || s.code) && <Step kit={kit} n={null} title={tr("slack.setup.you")} hint={null} state="now"><SayHello kit={kit} s={s} busy={change.isPending} change={change.mutate} /></Step>}
        {!!s.user && <View style={{ borderTopWidth: 1, borderTopColor: c.border }}>
          <FoldButton open={details.open} onToggle={details.toggle} label={tr("slack.details")} theme={theme} chevron="lead"
            style={(hovered, pressed) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 48 : 36, paddingHorizontal: pad.paddingHorizontal, backgroundColor: pressed || hovered ? c.surface2 : "transparent" })}>
            <Text style={t.meta}>{tr("slack.details")}</Text>
          </FoldButton>
          {details.open && <View style={[pad, { gap: 14 }]}>
            {(!!s.dropped || s.aacVoice === "needs-ffmpeg") && <View style={{ gap: 4 }}>
              {!!s.dropped && <Text style={t.meta}>{tr("slack.status.dropped", { count: s.dropped })}</Text>}
              {s.aacVoice === "needs-ffmpeg" && <Text style={[t.meta, { color: readable(c.statusWarning, c) }]} testID="slack-aac-voice">{tr("slack.status.aacNeedsFfmpeg")}</Text>}
            </View>}
            <MemberId kit={kit} s={s} change={change.mutate} />
            <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} title={tr("slack.otherMember")} loading={change.isPending} onPress={() => change.mutate({ action: "code" })} testID="slack-other-member" /></View>
            {s.dmLink && <View style={{ gap: 6 }}>
              <Text style={t.label}>{tr("slack.dm")}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={[mono(c.foreground), { flex: 1, minWidth: 0 }]} selectable numberOfLines={1}>{s.dmLink}</Text>
                <Button theme={theme} compact={compact} title={tr("slack.setup.copy")} onPress={() => copy(tr, s.dmLink!)} testID="slack-dm-copy" />
              </View>
              <Text style={t.meta}>{tr("slack.dmHint")}</Text>
            </View>}
            {!refused && !lost?.fix && tokens}
            <Text style={t.meta}>{tr("slack.voice")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Button theme={theme} compact={compact} kind="danger" title={tr("slack.disconnect")} loading={change.isPending} onPress={() => change.mutate({ action: "disconnect" })} testID="slack-disconnect" />
              <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{tr("slack.disconnectHint")}</Text>
            </View>
          </View>}
        </View>}
      </SettingsCard>}
    </FeatureBody>
  </SettingsSection>;
}

type Kit = { theme: Theme; compact: boolean; t: ReturnType<typeof text>; tr: Tr };
const mono = (color: string) => ({ fontFamily: "monospace", fontSize: 12, lineHeight: 16, color }) as const;
const copy = (tr: Tr, value: string) => { void copyText(value).then(() => notice(tr("slack.setup.copied")), () => notice(tr("slack.setup.copyFailed"))); };
const fieldStyle = ({ theme: { colors: c }, compact }: Kit) => ({ flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 }) as const;

/** One setup step: its number (a tick once done), its title and what to do. A later step is only its two lines. */
function Step({ kit: { theme, compact, t }, n, title, hint, state, children }: { kit: Kit; n: number | null; title: string; hint: string | null; state: "done" | "now" | "later"; children?: ReactNode }) {
  const c = theme.colors;
  return <View style={{ flexDirection: "row", gap: 10, paddingHorizontal: compact ? 16 : 14, paddingVertical: 14, borderTopWidth: n === 1 ? 0 : 1, borderTopColor: c.border, opacity: state === "later" ? 0.6 : 1 }}>
    {n !== null && <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: c.surface2 }}>
      {state === "done" ? <Icon name="Check" size={13} color={readable(c.statusSuccess, c)} /> : <Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{n}</Text>}
    </View>}
    <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
      <View style={{ gap: 2, minHeight: 22, justifyContent: "center" }}>
        <Text style={t.label}>{title}</Text>
        {hint && <Text style={t.meta}>{hint}</Text>}
      </View>
      {children}
    </View>
  </View>;
}

/** A real link: the page's name, opened in the browser. */
function Link({ kit: { theme, t }, title, url }: { kit: Kit; title: string; url: string }) {
  return <Text accessibilityRole="link" onPress={() => openLinkQuietly(url)} style={[t.meta, { color: theme.colors.foreground, fontWeight: "600", textDecorationLine: "underline" }]}>{title}</Text>;
}

/** Step 1: the name (saved as it's typed), the button that opens Slack with all of it filled in, the manifest folded. */
function CreateApp({ kit, setup, act }: { kit: Kit; setup: NonNullable<SlackStatus["setup"]>; act: (input: { action: "name"; name: string }) => Promise<SlackStatus> }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const cache = useQueryClient();
  const manifest = useFold("slack-manifest", false);
  // What was typed, or null for the kept (or suggested) name. Create and Copy wait until the answer holds that name.
  const [typed, setTyped] = useState<string | null>(null);
  const naming = useMutation({
    mutationFn: (name: string) => act({ action: "name", name }),
    onSuccess: next => cache.setQueryData(KEY, next),
    onError: e => pushToast("error", tr("slack.saveFailed", { why: errorText(e) })),
  });
  const named = typed === null || (naming.isSuccess && naming.variables === typed);
  const saveName = () => { if (!named && !naming.isPending) naming.mutate(typed); };
  const saveSoon = !named && !naming.isPending && !(naming.isError && naming.variables === typed);
  useEffect(() => { if (!saveSoon) return; const timer = setTimeout(saveName, NAME_SAVE_MS); return () => clearTimeout(timer); }, [typed, saveSoon]);
  return <View style={{ gap: 10 }}>
    <View style={{ gap: 6 }}>
      <Text style={t.meta}>{tr("slack.setup.name")}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: compact ? undefined : 360 }}>
        <Text style={[t.body, { color: c.foregroundMuted }]}>{tr("slack.setup.product")}</Text>
        <Field accessibilityLabel={tr("slack.setup.name")} value={typed ?? setup.name} onChangeText={setTyped} onBlur={saveName} onSubmitEditing={saveName} maxLength={80} placeholder={tr("slack.setup.namePlaceholder")} placeholderTextColor={c.foregroundMuted} autoCorrect={false} style={fieldStyle(kit)} />
      </View>
    </View>
    <View style={{ flexDirection: "row" }}>
      <Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title={tr("slack.setup.create")} disabled={!named} onPress={() => openLinkQuietly(setup.link)} testID="slack-create" />
    </View>
    <FoldButton open={manifest.open} onToggle={manifest.toggle} label={tr("slack.setup.manifest")} theme={theme} chevron="lead" style={() => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 24, alignSelf: "flex-start" })}>
      <Text style={t.meta}>{tr("slack.setup.manifest")}</Text>
    </FoldButton>
    {manifest.open && <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, backgroundColor: c.surface0, padding: 10, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{tr("slack.setup.manifestHint")}</Text>
        <Button theme={theme} compact={compact} title={tr("slack.setup.copy")} disabled={!named} onPress={() => copy(tr, setup.manifest)} testID="slack-manifest-copy" />
      </View>
      <ScrollView style={{ maxHeight: 176 }} nestedScrollEnabled testID="slack-manifest"><Text style={mono(c.foreground)} selectable>{setup.manifest}</Text></ScrollView>
    </View>}
  </View>;
}

/**
 * Step 2: the two masked boxes. A token goes straight to the worker as it's pasted and its box is emptied with the
 * answer, right or wrong; only when Slack couldn't be reached does it stay, for Try again. It lives in this component's
 * state for that moment only, so it is sent with a plain call: React Query would keep a mutation's variables.
 */
function TokenBoxes({ kit, s, broken }: { kit: Kit; s: SlackStatus; broken: boolean }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const send = useRoutedRpc(slackTokenRpc);
  const cache = useQueryClient();
  const [values, setValues] = useState<Record<Box, string>>({ app: "", bot: "" });
  const [checking, setChecking] = useState<Box | null>(null);
  const [said, setSaid] = useState<Record<Box, Partial<SlackPaste> | { failed: string } | null>>({ app: null, bot: null });
  // The newest text of each box, for a check that waited its turn; empty once the card is gone.
  const held = useRef<Record<Box, string>>({ app: "", bot: "" });
  const hold = (box: Box, value: string) => { held.current[box] = value; setValues(now => ({ ...now, [box]: value })); };
  const check = async (box: Box) => {
    const value = held.current[box];
    if (!value.trim()) return;
    setChecking(box); setSaid(now => ({ ...now, [box]: null }));
    try {
      const { paste, status } = await send({ text: value, box });
      if (!paste) return;
      if (!paste.retry) hold(box, "");
      // A token for the other box that didn't work is explained where it was pasted.
      setSaid(now => ({ ...now, [box]: paste, ...(paste.moved && paste.ok ? { [paste.box]: null } : {}), ...(paste.other ? { [paste.box === "app" ? "bot" : "app"]: { ok: false, ...paste.other } } : {}) }));
      cache.setQueryData(KEY, status);
    } catch (e) { setSaid(now => ({ ...now, [box]: { failed: errorText(e) } })); } finally { setChecking(null); }
  };
  const checkNow = useRef(check); checkNow.current = check;
  const [turns] = useState(() => inTurn<Box>(box => checkNow.current(box), CHECK_MS));
  useEffect(() => () => { turns.stop(); held.current = { app: "", bot: "" }; }, [turns]);
  const type = (box: Box, value: string) => { hold(box, value); turns.later(box, value.trim().length >= CHECK_FROM); };
  /** Drops an accepted token that waits for its pair, in the worker too: its box is back, and a kept token stays kept. */
  const forget = async (box: Box) => {
    try { const { status } = await send({ text: null, box }); setSaid(now => ({ ...now, [box]: null })); cache.setQueryData(KEY, status); }
    catch (e) { pushToast("error", tr("slack.saveFailed", { why: errorText(e) })); }
  };
  const box = (id: Box) => {
    const state = s.tokens[id], answer = said[id], other = id === "app" ? "bot" : "app";
    const paste = answer && "ok" in answer ? answer : null;
    const wrong = answer && "failed" in answer ? { problem: tr("slack.setup.failed", { why: answer.failed }), fix: null } : paste && !paste.ok ? paste : state === "refused" ? s.tokens.why : null;
    const again = !!values[id] && (!!answer && ("failed" in answer || answer.retry));
    const label = tr(`slack.setup.${id}`), url = id === "app" ? s.tokens.pages.appLevelTokens : s.tokens.pages.oauth;
    return <View key={id} style={{ gap: 6 }} testID={`slack-box-${id}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={[t.body, { color: c.foreground }]}>{label}</Text>
        {state === "checked" && <><Icon name="Check" size={13} color={readable(c.statusSuccess, c)} /><Text style={[t.meta, { color: readable(c.statusSuccess, c) }]}>{tr("slack.setup.good")}</Text>
          <Button theme={theme} compact={compact} kind="ghost" title={tr("slack.setup.change")} accessibilityLabel={`${tr("slack.setup.change")}: ${label}`} disabled={checking !== null} onPress={() => void forget(id)} testID={`slack-change-${id}`} /></>}
      </View>
      {state !== "checked" && <>
        <Text style={t.meta}>{tr(`slack.setup.${id}Hint`)} <Link kit={kit} title={tr(s.tokens.pages.appLevelTokens === s.tokens.pages.oauth ? "slack.setup.apps" : `slack.setup.${id}Page`)} url={url} /></Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: compact ? undefined : 520 }}>
          <Field accessibilityLabel={label} value={values[id]} onChangeText={v => type(id, v)} onSubmitEditing={() => turns.now(id)} placeholder={tr(`slack.setup.${id}Shape`)} placeholderTextColor={c.foregroundMuted}
            secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={checking !== id} maxLength={4000} style={[fieldStyle(kit), wrong ? { borderColor: c.statusDanger } : null]} />
          {again && <Button theme={theme} compact={compact} title={tr("slack.setup.retry")} onPress={() => turns.now(id)} />}
        </View>
      </>}
      <View accessibilityLiveRegion="polite">
        {checking === id ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Spinner color={c.foregroundMuted} size={12} label={tr("slack.setup.checking")} /><Text style={t.meta}>{tr("slack.setup.checking")}</Text></View>
          : wrong ? <Text style={[t.meta, { color: readable(c.statusDanger, c) }]}>{wrong.problem}{wrong.fix ? ` ${wrong.fix}` : ""}</Text>
            : paste?.moved && s.tokens[other] !== "empty" ? <Text style={t.meta}>{tr(id === "app" ? "slack.setup.movedToBot" : "slack.setup.movedToApp")}</Text>
              : state === "kept" ? <Text style={t.meta}>{tr("slack.setup.kept")}</Text> : null}
      </View>
    </View>;
  };
  // A token that broke later: its box alone, not the one that still works.
  return <View style={{ gap: 14 }}>{(["app", "bot"] as const).filter(id => !broken || s.tokens[id] !== "kept").map(box)}</View>;
}

/** Step 3: the one-time code. Whoever sends it to the app is the one it answers; the member id by hand is folded. */
function SayHello({ kit, s, busy, change }: { kit: Kit; s: SlackStatus; busy: boolean; change: (input: { action: "code" } | { action: "user"; user: string }) => void }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const byId = useFold("slack-member-id", false);
  const code = s.code?.state === "open" ? s.code.code : null;
  const fresh = <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} kind={code ? undefined : "primary"} title={tr("slack.setup.newCode")} loading={busy} onPress={() => change({ action: "code" })} testID="slack-new-code" /></View>;
  return <View style={{ gap: 10 }}>
    {code ? <>
      <Text style={t.meta}>{tr("slack.setup.youHint")}</Text>
      <Text selectable accessibilityLabel={code.split("").join(" ")} testID="slack-code" style={{ fontFamily: "monospace", fontSize: 28, lineHeight: 36, letterSpacing: 6, fontWeight: "700", color: c.foreground }}>{code}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title={tr("slack.setup.openDm")} onPress={() => { copy(tr, code); if (s.dmUrl) openLinkQuietly(s.dmUrl); }} testID="slack-code-open" />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Spinner color={c.foregroundMuted} size={12} label={tr("slack.setup.waiting")} />
          <Text style={t.meta}>{tr("slack.setup.waiting")}</Text>
        </View>
      </View>
      {s.code!.left !== null && <Text accessibilityRole="alert" style={[t.meta, { color: readable(c.statusWarning, c) }]}>{s.code!.left ? tr("slack.setup.wrong", { count: s.code!.left }) : tr("slack.setup.usedUp")}</Text>}
      {s.code!.left === 0 && fresh}
    </> : <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <Text style={[t.meta, { flexShrink: 1 }]}>{tr(s.code ? "slack.setup.expired" : "slack.setup.youLater")}</Text>
      {fresh}
    </View>}
    {!s.user && <FoldButton open={byId.open} onToggle={byId.toggle} label={tr("slack.setup.byId")} theme={theme} chevron="lead" style={() => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 24, alignSelf: "flex-start" })}>
      <Text style={t.meta}>{tr("slack.setup.byId")}</Text>
    </FoldButton>}
    {!s.user && byId.open && <MemberId kit={kit} s={s} change={change} />}
  </View>;
}

function MemberId({ kit, s, change }: { kit: Kit; s: SlackStatus; change: (input: { action: "user"; user: string }) => void }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const [user, setUser] = useState(s.user ?? "");
  useEffect(() => { setUser(s.user ?? ""); }, [s.user]);
  const dirty = user.trim() !== (s.user ?? "") && user.trim().length > 0;
  const save = () => change({ action: "user", user: user.trim() });
  return <View style={{ gap: 6 }}>
    <Text style={t.label}>{tr("slack.user")}</Text>
    <SubmitScope enabled={dirty} onSubmit={save} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Field accessibilityLabel={tr("slack.user")} value={user} onChangeText={setUser} placeholder={tr("slack.userPlaceholder")} placeholderTextColor={c.foregroundMuted} autoCapitalize="characters" autoCorrect={false} style={fieldStyle(kit)} />
      {dirty && <Button theme={theme} compact={compact} kind="primary" shortcut title={tr("slack.save")} onPress={save} />}
    </SubmitScope>
    <Text style={t.meta}>{tr("slack.userHint")}</Text>
  </View>;
}
