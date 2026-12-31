import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLineRpc } from "./fleet";
import { useLineHosts, type LineHost } from "./assistant-host";
import { ScrollView } from "./keyboard";
import { Text } from "./text";
import { Field } from "./field";
import type { FieldRef } from "./field";
import { FoldButton, openFold, useFold } from "./fold";
import { Button, SubmitScope, errorText, text, type Theme } from "./kit";
import { FeatureSwitch, useFeature } from "./features";
import { BRAND_ICONS } from "./brand-icons";
import { OpenRow, SubBody, UNDER } from "./settings-rows";
import { useText } from "./i18n";
import { Spinner } from "./motion";
import { readable, withAlpha } from "./theme";
import { notice, pushToast } from "./toast-store";
import { openLinkQuietly } from "./open-link";
import { slackActRpc, slackStatusRpc, slackTokenRpc } from "../shared/contracts";
import type { SlackPaste, SlackStatus } from "../shared/channel";
import type { SlackBackoffReason } from "../shared/slack";
import { SLACK_ICON_URL, slackAppMade } from "../shared/slack-steps";
import { FollowUpTile } from "./setup-dialog";
import { inTurn } from "./in-turn";

const SLACK = "slack-status";
/** Why the last read failed, or null. Kept while Retry runs: a query with nothing read yet looks unread again then, and its row would go. */
export function useReadFailure(q: { error: unknown; data: unknown; errorUpdateCount: number }): string | null {
  const last = useRef("");
  if (q.error) last.current = errorText(q.error);
  return q.error || !q.data && q.errorUpdateCount ? last.current : null;
}
/** A line's status in the cache: with several hosts, each its own. */
export const lineKey = (line: string, host: LineHost | null) => ["follow-up", line, ...(host ? [host.hostId] : [])];
/** While something is about to change by itself (connecting, waiting for the code), and while the line retries. */
const SOON_MS = 1_500, POLL_MS = 5_000;
/** The app's name saves by itself this long after the last key; the manifest and the link then come back with it. */
const NAME_SAVE_MS = 400;
/** A box is checked this long after its text stopped changing: at once after a paste, and never while a token is typed. */
const CHECK_MS = 350, CHECK_FROM = 12;

/** Create was pressed or the manifest copied: from then on there is an app to give an icon. Kept on the device as a fold is, since making the app leaves for Slack and a phone may load Paseo afresh after. */
const APP_ASKED = "slack-app-asked";

type Box = "app" | "bot";
type Tr = ReturnType<typeof useText>;

/** What Slack said when it refused the newest answer: the line is up, and nothing gets through. */
const undelivered = (s: SlackStatus) => typeof s.answer === "object" ? s.answer : null;

/** The status line's words: one state, from the line's own status (never a token). */
export function slackStatusLine(s: SlackStatus | null | undefined, tr: Tr): string {
  if (!s || !s.connected && !s.moved) return tr("slack.status.off");
  if (s.moved) return tr(`slack.moved.line.${s.moved.state}`);
  const team = s.team?.name ?? "Slack";
  if (s.transport.state === "unauthorized" || s.tokens.why) return tr("slack.status.unauthorized");
  if (s.transport.state === "connected") return s.user && !undelivered(s) ? tr("slack.done", { team }) : tr("slack.status.connected", { team });
  if (!s.transport.failures) return tr("slack.connecting", { team });
  const known = s.transport.reason as SlackBackoffReason | null | undefined;
  return tr("slack.status.backoff", { team, why: known ? tr(`slack.status.retry.${known}`) : s.transport.lastError ?? "", seconds: Math.max(1, Math.round((s.transport.retryInMs ?? 0) / 1_000)) });
}

/**
 * Settings → Connections → Slack (docs/channels.md#slack): one row. Inside it the line's one switch, off by default
 * (invariant 1110): on, three steps (create the app, paste its two tokens, send it a code), then the chat with everything
 * else under Details; and what Follow-up reads in Slack (`reads`), with a switch of its own. Off: nothing is read. The manifest, the links and the words for Slack's errors come with the status, so
 * none ships in the client.
 */
export function SlackSettings({ reads = null, ...p }: { theme: Theme; compact: boolean; place: Place; /** What Follow-up reads in Slack, drawn inside the same row: the page's (client/connections.tsx). */ reads?: SlackReads }) {
  const hosts = useLineHosts();
  return <>{(hosts ?? [null]).map((host, i) => <SlackCard key={i ? host!.hostId : "line"} {...p} host={host} lead={i ? hosts![0]! : null} reads={i ? null : reads} />)}</>;
}
/** Where a service's row is drawn: under Connected once it works, under Add until then. */
export type Place = "connected" | "add";
export type SlackReads = { on: boolean; line: string | null; bad: boolean; rows: ReactNode } | null;

/** The line on one host. `host`: null with one host; `lead`: the Assistant's host, on the card of a line another host still has (drawn only while its switch is on). */
function SlackCard({ theme, compact, place, host, lead, reads }: { theme: Theme; compact: boolean; place: Place; host: LineHost | null; lead: LineHost | null; reads: SlackReads }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const feature = useFeature("slack", host);
  const on = feature.on, KEY = lineKey(SLACK, host);
  const read = useLineRpc(slackStatusRpc, host); const act = useLineRpc(slackActRpc, host);
  const cache = useQueryClient();
  const status = useQuery({
    queryKey: KEY, enabled: on, staleTime: 0, retry: false, refetchOnWindowFocus: true,
    queryFn: () => read({}),
    refetchInterval: q => {
      const s = q.state.data as SlackStatus | undefined;
      if (!s?.connected) return s?.moved ? POLL_MS : false;
      if (s.code?.state === "open" || s.answer === "soon" || (!s.transport.failures && s.transport.state !== "connected" && s.transport.state !== "unauthorized")) return SOON_MS;
      if (s.moved) return POLL_MS;
      return s.transport.state === "backoff" || s.aacVoice === null ? POLL_MS : false;
    },
  });
  const s = status.data ?? null, why = useReadFailure(status);
  const change = useMutation({
    mutationFn: (input: Parameters<typeof act>[0]) => act(input),
    onSuccess: next => cache.setQueryData(KEY, next),
    onError: e => pushToast("error", tr("slack.saveFailed", { why: errorText(e) })),
  });
  const refused = !!s?.connected && (s.transport.state === "unauthorized" || !!s.tokens.why);
  const started = !!s && slackAppMade(s.tokens);
  const details = useFold(lead ? `slack-details:${host!.hostId}` : "slack-details", false);
  const asked = useFold(APP_ASKED, false).open;
  const kit: Kit = { theme, compact, t, tr, host };
  const tokens = s && <TokenBoxes kit={kit} s={s} broken={refused} />;
  const lost = s && !refused ? undelivered(s) : null;
  const home = s?.homeScreen;
  const line = (value: string, testID: string, lines?: number) => <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <Text style={[mono(c.foreground), { flex: 1, minWidth: 0 }]} selectable numberOfLines={lines}>{value}</Text>
    <Button theme={theme} compact={compact} title={tr("slack.setup.copy")} onPress={() => copy(tr, value)} testID={testID} />
  </View>;

  if (lead && !on) return null;
  const name = tr("slack.section"), offline = !!host && !host.rpc;
  // Under Add until it answers someone, or its messages are read: the steps never move away while they are followed.
  const moved = s?.moved ?? null, stuck = !!moved && ["off", "gone"].includes(moved.state), elsewhere = !!moved && ["other", "unknown"].includes(moved.state);
  const works = !!lead || !!reads?.on || !!moved || !!s?.connected && (!!s.user || refused);
  // Before its first read, or its switch's, it is in neither, so it never stands under Add and then moves away from under a press.
  if (works !== (place === "connected") || !works && !offline && (on || feature.unread) && status.isPending && why === null) return null;
  const id = lead ? `brief.slack:${host!.hostId}` : "brief.slack";
  const failed = on && !offline && why !== null;
  // Connected and answering nobody yet: one step is left, so never a green dot.
  const unfinished = place === "add" && on && !!s?.connected;
  const said = [on && (s?.connected || moved) ? slackStatusLine(s, tr) : null, unfinished && s.transport.state === "connected" && tr("settings.connections.oneStepLeft"), reads?.line].filter(Boolean).join(" · ");
  const spinning = !!s?.connected && moved?.state !== "unknown" && !refused && !s.transport.failures && s.transport.state !== "connected";
  // With messages to read there too, the row opens on its two choices and turns neither on.
  const setUp = () => { openFold(id); if (!on && !reads) feature.set(true); };
  return <OpenRow theme={theme} compact={compact} id={id} testID="slack-row" title={lead ? tr("telegram.host.title", { app: name, host: host!.label }) : name}
    mark={<Icon icon={BRAND_ICONS.slack} size={15} color={c.foreground} />} line={offline ? tr("telegram.host.offline", { app: name, host: host!.label }) : failed ? tr("slack.readFailed", { why: why! }) : said || tr("settings.connections.slackGives")}
    tone={offline || failed ? "warn" : !said ? null : refused || reads?.bad || lost || stuck || s?.transport.failures ? "warn" : spinning || unfinished || elsewhere ? null : "ok"}
    controls={failed ? <Button theme={theme} compact={compact} title={tr("telegram.setup.retry")} loading={status.isFetching} onPress={() => void status.refetch()} testID="slack-retry" /> : spinning && <Spinner color={c.foregroundMuted} size={14} label={slackStatusLine(s, tr)} />}
    opener={place === "add" && !offline && !failed && <Button theme={theme} compact={compact} title={tr("telegram.startAction")} accessibilityLabel={`${tr("telegram.startAction")}: ${name}`} loading={feature.busy} onPress={setUp} testID="slack-set-up" />}>
    {host && !lead && !offline && <SubBody theme={theme} compact={compact}><LineOn kit={kit} host={host} app={name} /></SubBody>}
    {!offline && <FeatureSwitch id="slack" host={host} label={tr("settings.connections.slackLine")} look={{ theme, compact }} />}
    {on && !offline && <>
      {moved && <Moved kit={kit} moved={moved} dm={s!.dmUrl} busy={change.isPending} again={() => change.mutate({ action: "connect" })} />}
      {s && !s.connected && !moved && !lead && <View testID="slack-steps">
        <Step kit={kit} n={1} title={tr(started ? "slack.setup.created" : "slack.setup.title")} hint={started ? null : tr("slack.setup.createHint")} state={started ? "done" : "now"}>
          {!started && s.setup && <CreateApp kit={kit} setup={s.setup} act={act} />}
          {(started || asked) && <AppIcon kit={kit} pages={s.tokens.pages} />}
        </Step>
        <Step kit={kit} n={2} title={tr("slack.setup.tokens")} hint={tr("slack.setup.tokensHint")} state="now">{tokens}</Step>
        <Step kit={kit} n={3} title={tr("slack.setup.you")} hint={tr("slack.setup.youLater")} state="later" />
      </View>}
      {s?.connected && !moved && <View testID="slack-connected">
        {lead && <Elsewhere kit={kit} lead={lead} host={host!} line={SLACK} app={name} busy={change.isPending} disconnect={() => change.mutate({ action: "disconnect" })} />}
        {lost && <SubBody theme={theme} compact={compact} testID="slack-undelivered">
          <Text accessibilityRole="alert" style={[t.meta, { color: readable(c.statusWarning, c) }]}>{lost.problem}{lost.fix ? ` ${lost.fix}` : ""}</Text>
          {lost.fix && tokens}
        </SubBody>}
        {refused ? <SubBody theme={theme} compact={compact}>{tokens}</SubBody>
          : (!s.user || s.code) && <Step kit={kit} n={null} title={tr("slack.setup.you")} hint={null} state="now"><SayHello kit={kit} s={s} busy={change.isPending} change={change.mutate} /></Step>}
        {!s.user && !refused && <SubBody theme={theme} compact={compact}><AppIcon kit={kit} pages={s.tokens.pages} /></SubBody>}
        {!!s.user && <SubBody theme={theme} compact={compact}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            {s.dmUrl && !refused && <Button theme={theme} compact={compact} icon="ExternalLink" title={tr("slack.openDm")} onPress={() => openLinkQuietly(s.dmUrl!)} testID="slack-open-dm" />}
            <FoldButton open={details.open} onToggle={details.toggle} label={tr("slack.details")} theme={theme} chevron="lead"
              style={() => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 32 })}>
              <Text style={t.meta}>{tr("slack.details")}</Text>
            </FoldButton>
          </View>
          {details.open && <View style={{ gap: 14 }}>
            {(!!s.dropped || s.aacVoice === "needs-ffmpeg") && <View style={{ gap: 4 }}>
              {!!s.dropped && <Text style={t.meta}>{tr("slack.status.dropped", { count: s.dropped })}</Text>}
              {s.aacVoice === "needs-ffmpeg" && <Text style={[t.meta, { color: readable(c.statusWarning, c) }]} testID="slack-aac-voice">{tr("slack.status.aacNeedsFfmpeg")}</Text>}
            </View>}
            <MemberId kit={kit} s={s} change={change.mutate} />
            <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} title={tr("slack.otherMember")} loading={change.isPending} onPress={() => change.mutate({ action: "code" })} testID="slack-other-member" /></View>
            {s.dmLink && <View style={{ gap: 6 }}>
              <Text style={t.label}>{tr("slack.dm")}</Text>
              {line(s.dmLink, "slack-dm-copy", 1)}
            </View>}
            {home && <View style={{ gap: 6 }} testID="slack-home-screen">
              <Text style={t.label}>{tr("slack.homeScreen")}</Text>
              {home.steps.map((step, i) => <Text key={i} style={t.meta}>{home.script ? `${i + 1}. ` : ""}{step}</Text>)}
              {home.script && line(home.script, "slack-home-copy")}
              {home.link && <Link kit={kit} title={home.link.title} url={home.link.url} />}
            </View>}
            <AppIcon kit={kit} pages={s.tokens.pages} />
            {!refused && !lost?.fix && tokens}
            <Text style={t.meta}>{tr("slack.voice")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Button theme={theme} compact={compact} kind="danger" title={tr("slack.disconnect")} loading={change.isPending} onPress={() => change.mutate({ action: "disconnect" })} testID="slack-disconnect" />
              <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{tr("slack.disconnectHint")}</Text>
            </View>
          </View>}
        </SubBody>}
      </View>}
    </>}
    {reads?.rows}
  </OpenRow>;
}

export type Kit = { theme: Theme; compact: boolean; t: ReturnType<typeof text>; tr: Tr; /** The host the card is about; null with one host. */ host: LineHost | null };

/** Which host the row sets up. While that host can't be reached the row says so instead: no box to paste into. Its title stays plain, which Settings search looks for. */
export function LineOn({ kit: { t, tr }, host, app }: { kit: Kit; host: LineHost; app: string }) {
  return <Text style={t.meta} testID="line-on">{tr("telegram.host.on", { app, host: host.label })}</Text>;
}

/** On a line another host still has: the Assistant is on `lead` now, and once a line is connected there, Disconnect for this one. */
export function Elsewhere({ kit: { theme, compact, t, tr }, lead, host, line, app, busy, disconnect }: { kit: Kit; lead: LineHost; host: LineHost; line: string; app: string; busy: boolean; disconnect: () => void }) {
  // What the card above read; it draws first.
  const there = !!(useQuery({ queryKey: lineKey(line, lead), queryFn: skipToken }).data as { connected?: boolean } | undefined)?.connected;
  return <SubBody theme={theme} compact={compact} testID="line-elsewhere">
    <Text style={t.meta}>{tr(there ? "telegram.host.moved" : "telegram.host.move", { app, host: lead.label })}</Text>
    {there && <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} title={tr("telegram.host.disconnect", { host: host.label })} loading={busy} onPress={disconnect} testID="line-disconnect-there" /></View>}
  </SubBody>;
}
/** The app is the Slack plugin's (docs/channels.md#slack-moved): what that means for the messages, and the way back when it is gone. */
function Moved({ kit: { theme, compact, t, tr }, moved, dm, busy, again }: { kit: Kit; moved: NonNullable<SlackStatus["moved"]>; dm: string | null; busy: boolean; again: () => void }) {
  const back = moved.back && (moved.state === "off" || moved.state === "gone");
  return <SubBody theme={theme} compact={compact} testID="slack-moved">
    <Text style={t.meta}>{tr(`slack.moved.hint.${moved.state}`)}</Text>
    {(back || dm && moved.state === "on") && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
      {back ? <Button theme={theme} compact={compact} title={tr("slack.moved.again")} loading={busy} onPress={again} testID="slack-connect-again" />
        : <Button theme={theme} compact={compact} icon="ExternalLink" title={tr("slack.openDm")} onPress={() => openLinkQuietly(dm!)} testID="slack-open-dm" />}
    </View>}
  </SubBody>;
}
const mono = (color: string) => ({ fontFamily: "monospace", fontSize: 12, lineHeight: 16, color }) as const;
export const copy = (tr: Tr, value: string, done?: () => void) => { void copyText(value).then(() => { notice(tr("slack.setup.copied")); done?.(); }, () => notice(tr("slack.setup.copyFailed"))); };
export const fieldStyle = ({ theme: { colors: c }, compact }: Kit) => ({ flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 }) as const;

/** One setup step: its number (a tick once done), its title and what to do. A later step is only its two lines. */
export function Step({ kit: { theme, compact, t }, n, title, hint, state, children }: { kit: Kit; n: number | null; title: string; hint: string | null; state: "done" | "now" | "later"; children?: ReactNode }) {
  const c = theme.colors;
  return <View {...UNDER} style={{ flexDirection: "row", gap: 10, paddingLeft: compact ? 24 : 56, paddingRight: 16, paddingVertical: 14, borderTopWidth: 1, borderTopColor: c.border, opacity: state === "later" ? 0.6 : 1 }}>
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
export function Link({ kit: { theme, t }, title, url }: { kit: Kit; title: string; url: string }) {
  return <Text accessibilityRole="link" onPress={() => openLinkQuietly(url)} style={[t.meta, { color: theme.colors.foreground, fontWeight: "600", textDecorationLine: "underline" }]}>{title}</Text>;
}

/** Slack's links lead to the app itself only once its App-level token named it; before that, to the list of apps. */
const appKnown = (pages: SlackStatus["tokens"]["pages"]) => pages.appLevelTokens !== pages.oauth;

/**
 * Optional, so it never holds a step back: the icon, its file, and the page in Slack that takes it (Basic Information →
 * Display Information, the page the App-level token is on). After step 1 once there is an app to give it
 * to, then under the code; once setup is done, only under Details. The same words and place as Send to Paseo's setup.
 */
function AppIcon({ kit, pages }: { kit: Kit; pages: SlackStatus["tokens"]["pages"] }) {
  const { t, tr } = kit; const c = kit.theme.colors; const known = appKnown(pages);
  return <View style={{ flexDirection: "row", gap: 12 }} testID="slack-app-icon">
    {/* The outline shows the dark tile's edge on a dark card. */}
    <View style={{ alignSelf: "flex-start", borderWidth: 1, borderColor: withAlpha(c.foreground, 0.2), borderRadius: 10, overflow: "hidden" }}><FollowUpTile size={44} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text style={[t.body, { color: c.foreground }]}>{tr("slack.setup.icon")}</Text>
      <Text style={t.meta}>{tr("slack.setup.iconHint")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 4 }}>
        <Link kit={kit} title={tr("slack.setup.iconFile")} url={SLACK_ICON_URL} />
        <Link kit={kit} title={tr(known ? "slack.setup.appPage" : "slack.setup.apps")} url={pages.appLevelTokens} />
      </View>
    </View>
  </View>;
}

/** Step 1: the name (saved as it's typed), the button that opens Slack with all of it filled in (without a name it asks first, in its own place), the manifest folded. */
function CreateApp({ kit, setup, act }: { kit: Kit; setup: NonNullable<SlackStatus["setup"]>; act: (input: { action: "name"; name: string }) => Promise<SlackStatus> }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const cache = useQueryClient(), KEY = lineKey(SLACK, kit.host);
  const manifest = useFold("slack-manifest", false);
  // What was typed, or null for the kept (or suggested) name. Create and Copy wait until the answer holds that name.
  const [typed, setTyped] = useState<string | null>(null);
  const [asking, setAsking] = useState(false), field = useRef<FieldRef>(null), ask = asking && setup.ask;
  const create = () => {
    setAsking(!ask && !!setup.ask);
    if (ask || !setup.ask) { openLinkQuietly(setup.link); openFold(APP_ASKED); }
  };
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
        <Field ref={field} accessibilityLabel={tr("slack.setup.name")} value={typed ?? setup.name} onChangeText={setTyped} onBlur={saveName} onSubmitEditing={saveName} maxLength={80} placeholder={tr("slack.setup.namePlaceholder")} placeholderTextColor={c.foregroundMuted} autoCorrect={false} style={fieldStyle(kit)} />
        <Text style={[t.body, { color: c.foregroundMuted }]}>)</Text>
      </View>
      {setup.note && <Text style={t.meta} testID="slack-name-note">{setup.note}</Text>}
    </View>
    <View style={{ gap: 10 }} testID="slack-make">
      {ask && <View style={{ gap: 2 }}><Text style={t.label}>{ask.title}</Text><Text style={t.meta}>{ask.why}</Text></View>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {ask && <Button theme={theme} compact={compact} kind="primary" title={ask.back} onPress={() => { setAsking(false); field.current?.focus(); }} />}
        <Button theme={theme} compact={compact} kind={ask ? "secondary" : "primary"} icon="ExternalLink" title={ask ? ask.create : tr("slack.setup.create")} disabled={!named} onPress={create} testID="slack-create" />
      </View>
    </View>
    <FoldButton open={manifest.open} onToggle={manifest.toggle} label={tr("slack.setup.manifest")} theme={theme} chevron="lead" style={() => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 24, alignSelf: "flex-start" })}>
      <Text style={t.meta}>{tr("slack.setup.manifest")}</Text>
    </FoldButton>
    {manifest.open && <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, backgroundColor: c.surface0, padding: 10, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{tr("slack.setup.manifestHint")}</Text>
        <Button theme={theme} compact={compact} title={tr("slack.setup.copy")} disabled={!named} onPress={() => copy(tr, setup.manifest, () => openFold(APP_ASKED))} testID="slack-manifest-copy" />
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
  const send = useLineRpc(slackTokenRpc, kit.host), KEY = lineKey(SLACK, kit.host);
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
    const label = tr(`slack.setup.${id}`), url = id === "app" ? s.tokens.pages.appLevelTokens : s.tokens.pages.install;
    return <View key={id} style={{ gap: 6 }} testID={`slack-box-${id}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={[t.body, { color: c.foreground }]}>{label}</Text>
        {state === "checked" && <><Icon name="Check" size={13} color={readable(c.statusSuccess, c)} /><Text style={[t.meta, { color: readable(c.statusSuccess, c) }]}>{tr("slack.setup.good")}</Text>
          <Button theme={theme} compact={compact} kind="ghost" title={tr("slack.setup.change")} accessibilityLabel={`${tr("slack.setup.change")}: ${label}`} disabled={checking !== null} onPress={() => void forget(id)} testID={`slack-change-${id}`} /></>}
      </View>
      {state !== "checked" && <>
        <Text style={t.meta}>{tr(`slack.setup.${id}Hint`)} <Link kit={kit} title={tr(appKnown(s.tokens.pages) ? `slack.setup.${id}Page` : "slack.setup.apps")} url={url} /></Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: compact ? undefined : 520 }}>
          <Field accessibilityLabel={label} value={values[id]} onChangeText={v => type(id, v)} onSubmitEditing={() => turns.now(id)} placeholder={tr(`slack.setup.${id}Shape`)} placeholderTextColor={c.foregroundMuted}
            secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={checking !== id} maxLength={4000} style={[fieldStyle(kit), wrong ? { borderColor: c.statusDanger } : null]} />
          {again && <Button theme={theme} compact={compact} title={tr("slack.setup.retry")} onPress={() => turns.now(id)} />}
        </View>
      </>}
      <View accessibilityLiveRegion="polite">
        {checking === id ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Spinner color={c.foregroundMuted} size={12} label={tr("slack.setup.checking")} /><Text style={t.meta}>{tr("slack.setup.checking")}</Text></View>
          : wrong ? <Text style={[t.meta, { color: readable(c.statusDanger, c) }]}>{wrong.problem}{wrong.fix ? ` ${wrong.fix}` : ""}</Text>
            : paste?.moved && s.tokens[other] !== "empty" ? <Text style={t.meta}>{tr("slack.setup.moved", { token: tr(`slack.setup.${other}`) })}</Text>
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
