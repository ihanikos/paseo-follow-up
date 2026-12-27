import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { skipToken, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLineRpc } from "./fleet";
import { useLineHosts, type LineHost } from "./assistant-host";
import { useOptimisticSetting } from "./optimistic-setting";
import { Text } from "./text";
import { Field } from "./field";
import { FoldButton, openFold, useFold } from "./fold";
import { OpenRow, SubBody } from "./settings-rows";
import { Button, Switch, errorText, text, type Theme } from "./kit";
import { useText } from "./i18n";
import { Spinner } from "./motion";
import { readable } from "./theme";
import { pushToast } from "./toast-store";
import { openLinkQuietly } from "./open-link";
import { telegramActRpc, telegramStatusRpc, telegramTokenRpc } from "../shared/contracts";
import type { TelegramPaste, TelegramStatus } from "../shared/channel";
import { inTurn, pasted } from "./in-turn";
import { Elsewhere, LineOn, Link, Step, copy, fieldStyle, lineKey, useReadFailure, type Kit, type Place } from "./slack-settings";

const TELEGRAM = "telegram-status";
/** While a code waits to be sent, and while the line retries. */
const SOON_MS = 1_500, POLL_MS = 5_000;
/** A pasted token is checked by itself, this long after the paste; a typed one on Enter or Check. */
const CHECK_MS = 350;
/** BotFather's chat with the command already in the message box (core.telegram.org/api/links): one press on Send. */
const botFather = (command: "newbot" | "token") => `https://t.me/BotFather?text=/${command}`;

type Change = (input: { action: "pair" | "disconnect" } | { action: "unpair"; who: string }) => void;
type Switched = { action: "reactions"; enable_reactions: boolean } | { action: "questions"; enable_questions: boolean };

/** The status line's words: one state, from the line's own status (never a token). `rival`: the other host whose Follow-up reads the same bot. */
export function telegramStatusLine(s: TelegramStatus, tr: Kit["tr"], rival: string | null = null): string {
  const bot = s.bot ?? "Telegram";
  if (s.transport.state === "unauthorized") return tr("telegram.status.unauthorized");
  if (s.transport.state === "conflict") return rival ? tr("telegram.host.conflict", { bot, host: rival }) : tr("telegram.status.conflict", { bot });
  if (s.transport.failures) return tr("telegram.status.backoff", { why: s.transport.lastError ?? "", seconds: Math.max(1, Math.round((s.transport.retryInMs ?? 0) / 1_000)) });
  return s.paired.length ? tr("telegram.status.paired", { bot, names: s.paired.map(p => p.name).join(", ") }) : tr("telegram.status.connected", { bot });
}

/**
 * Settings → Connections → Telegram (docs/channels.md#settings-and-tools). Nothing runs until a bot is connected, so there is
 * no switch: one row, which opens three steps (make a bot, paste its token, press Start in its chat), then its chat and
 * everything else under Details. The words for a refused token come with the worker's answer.
 */
export function TelegramSettings(p: { theme: Theme; compact: boolean; place: Place }) {
  const hosts = useLineHosts();
  return <>{(hosts ?? [null]).map((host, i) => <TelegramCard key={i ? host!.hostId : "line"} {...p} host={host} lead={i ? hosts![0]! : null} others={i ? NONE : hosts?.slice(1) ?? NONE} />)}</>;
}
const NONE: readonly LineHost[] = [];

/** The line on one host. `host`: null with one host; `lead`: the Assistant's host, on the card of a line another host still has (drawn only while connected). */
function TelegramCard({ theme, compact, place, host, lead, others }: { theme: Theme; compact: boolean; place: Place; host: LineHost | null; lead: LineHost | null; others: readonly LineHost[] }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const KEY = lineKey(TELEGRAM, host);
  const read = useLineRpc(telegramStatusRpc, host); const act = useLineRpc(telegramActRpc, host);
  const cache = useQueryClient();
  const status = useQuery({
    queryKey: KEY, staleTime: 0, retry: false, refetchOnWindowFocus: true,
    queryFn: () => read({}),
    refetchInterval: q => {
      const s = q.state.data as TelegramStatus | undefined;
      if (!s?.connected) return false;
      return s.code?.state === "open" ? SOON_MS : s.transport.failures || s.transport.state === "conflict" ? POLL_MS : false;
    },
  });
  const s = status.data ?? null, why = useReadFailure(status);
  const change = useMutation({
    mutationFn: (input: Parameters<typeof act>[0]) => act(input),
    onSuccess: next => cache.setQueryData(KEY, next),
    onError: e => pushToast("error", tr("telegram.saveFailed", { why: errorText(e) })),
  });
  // The host whose Follow-up reads the same bot, from what its own card read.
  const rivals = lead ? [lead] : others;
  const theirs = useQueries({ queries: rivals.map(h => ({ queryKey: lineKey(TELEGRAM, h), queryFn: skipToken })) });
  const rival = s?.connected && s.bot ? rivals[theirs.findIndex(q => { const x = q.data as TelegramStatus | undefined; return !!x?.connected && x.bot === s.bot; })] ?? null : null;
  const details = useFold(lead ? `telegram-details:${host!.hostId}` : "telegram-details", false);
  const kit: Kit = { theme, compact, t, tr, host };
  const refused = s?.transport.state === "unauthorized";
  const trouble = !!s && (refused || s.transport.state === "conflict" || s.transport.failures > 0);

  if (lead && !s?.connected) return null;
  // Under Add until it answers someone: the steps never move away while they are followed.
  const works = !!lead || !!s?.connected && (!!s.paired.length || refused);
  const offline = !!host && !host.rpc;
  // Before its first read it is in neither, so it never stands under Add and then moves away from under a press.
  if (works !== (place === "connected") || !works && !offline && status.isPending && why === null) return null;
  const name = tr("telegram.section"), id = lead ? `brief.telegram:${host!.hostId}` : "brief.telegram";
  // A bot nobody pressed Start with answers no one yet: never a green dot.
  const unfinished = place === "add" && !!s?.connected && !trouble;
  const look = { theme, compact };
  return <OpenRow {...look} id={id} testID="telegram-row" title={lead ? tr("telegram.host.title", { app: name, host: host!.label }) : name} mark={<Icon name="Send" size={15} color={c.foreground} />}
    line={offline ? tr("telegram.host.offline", { app: name, host: host!.label }) : s?.connected ? [telegramStatusLine(s, tr, rival?.label), unfinished && tr("settings.connections.oneStepLeft")].filter(Boolean).join(" · ") : why !== null ? `${tr("telegram.readFailed")} ${why}` : tr("telegram.startHint")} tone={offline || trouble || why !== null ? "warn" : s?.connected && !unfinished ? "ok" : null}
    controls={!offline && why !== null && <Button {...look} title={tr("telegram.setup.retry")} loading={status.isFetching} onPress={() => void status.refetch()} />}
    opener={place === "add" && !offline && why === null && <Button {...look} title={tr("telegram.startAction")} accessibilityLabel={`${tr("telegram.startAction")}: ${name}`} onPress={() => openFold(id)} testID="telegram-set-up" />}>
    {host && !lead && !offline && <SubBody {...look}><LineOn kit={kit} host={host} app={name} /></SubBody>}
    {s && !s.connected && !offline && <View testID="telegram-steps">
      <Step kit={kit} n={1} title={tr("telegram.setup.make")} hint={tr("telegram.setup.makeHint")} state="now">
        <View style={{ flexDirection: "row" }}><Button {...look} kind="primary" icon="ExternalLink" title={tr("telegram.setup.open")} onPress={() => openLinkQuietly(botFather("newbot"))} testID="telegram-botfather" /></View>
      </Step>
      <Step kit={kit} n={2} title={tr("telegram.setup.token")} hint={tr("telegram.setup.tokenHint")} state="now"><TokenBox kit={kit} /></Step>
      <Step kit={kit} n={3} title={tr("telegram.setup.you")} hint={tr("telegram.setup.youLater")} state="later" />
    </View>}
    {s?.connected && !offline && <View testID="telegram-connected">
      {lead && <Elsewhere kit={kit} lead={lead} host={host!} line={TELEGRAM} app={name} busy={change.isPending} disconnect={() => change.mutate({ action: "disconnect" })} />}
      {refused ? <SubBody {...look}><TokenBox kit={kit} refused /></SubBody>
        : (!s.paired.length || s.code) && <Step kit={kit} n={null} title={tr(s.paired.length ? "telegram.setup.someone" : "telegram.setup.you")} hint={null} state="now"><Pair kit={kit} s={s} busy={change.isPending} change={change.mutate} /></Step>}
      <SubBody {...look}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          {!!s.paired.length && !!s.bot && !refused && <Button {...look} icon="ExternalLink" title={tr("telegram.openChat")} onPress={() => openLinkQuietly(`https://t.me/${s.bot!.replace(/^@/, "")}`)} testID="telegram-open-chat" />}
          <FoldButton open={details.open} onToggle={details.toggle} label={tr("telegram.details")} theme={theme} chevron="lead" style={() => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 32 })}>
            <Text style={t.meta}>{tr("telegram.details")}</Text>
          </FoldButton>
        </View>
        {details.open && <Details kit={kit} s={s} refused={!!refused} busy={change.isPending} change={change.mutate} />}
      </SubBody>
    </View>}
  </OpenRow>;
}

/**
 * Step 2: the masked box. What is pasted goes straight to the worker, and the box is emptied with the answer, right or
 * wrong; only when Telegram couldn't be reached does it stay, for Try again. It is sent with a plain call: React Query
 * would keep a mutation's variables.
 */
function TokenBox({ kit, refused = false }: { kit: Kit; refused?: boolean }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const send = useLineRpc(telegramTokenRpc, kit.host), KEY = lineKey(TELEGRAM, kit.host);
  const cache = useQueryClient();
  const [value, setValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [typed, setTyped] = useState(false);
  const [said, setSaid] = useState<TelegramPaste | { failed: string } | null>(null);
  // The newest text, for a check that waited its turn; empty once the card is gone.
  const held = useRef("");
  const hold = (next: string) => { held.current = next; setValue(next); };
  const check = async () => {
    const given = held.current;
    if (!given.trim()) return;
    setChecking(true); setSaid(null);
    try {
      const { paste, status } = await send({ text: given });
      if (!paste.retry) hold("");
      setSaid(paste);
      cache.setQueryData(KEY, status);
    } catch (e) { setSaid({ failed: errorText(e) }); } finally { setChecking(false); }
  };
  const checkNow = useRef(check); checkNow.current = check;
  const [turns] = useState(() => inTurn<"token">(() => checkNow.current(), CHECK_MS));
  useEffect(() => () => { turns.stop(); held.current = ""; }, [turns]);
  const wrong = !said ? null : "failed" in said ? tr("telegram.setup.failed", { why: said.failed }) : said.ok ? null : [said.problem, said.fix].filter(Boolean).join(" ");
  const again = !!value && !!said && ("failed" in said || said.retry);
  const label = tr("telegram.setup.box");
  return <View style={{ gap: 6 }} testID="telegram-box">
    {refused && <Text style={t.meta}>{tr("telegram.setup.renew")} <Link kit={kit} title={tr("telegram.setup.open")} url={botFather("token")} /></Text>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: compact ? undefined : 520 }}>
      <Field accessibilityLabel={label} value={value} onChangeText={v => { const whole = pasted(value, v); setTyped(!whole && !!v.trim()); turns.later("token", whole); if (v !== held.current) setSaid(null); hold(v); }} onSubmitEditing={() => turns.now("token")} placeholder={tr("telegram.setup.shape")} placeholderTextColor={c.foregroundMuted}
        secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={!checking} maxLength={4000} style={[fieldStyle(kit), wrong ? { borderColor: c.statusDanger } : null]} />
      {(again || typed && !!value.trim() && !checking) && <Button theme={theme} compact={compact} title={tr(again ? "telegram.setup.retry" : "telegram.setup.check")} onPress={() => turns.now("token")} />}
    </View>
    <View accessibilityLiveRegion="polite">
      {checking ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Spinner color={c.foregroundMuted} size={12} label={tr("telegram.setup.checking")} /><Text style={t.meta}>{tr("telegram.setup.checking")}</Text></View>
        : wrong ? <Text style={[t.meta, { color: readable(c.statusDanger, c) }]}>{wrong}</Text>
          : said ? <Text style={t.meta}>{tr("telegram.setup.saved")}</Text> : null}
    </View>
  </View>;
}

/** Step 3: a link that opens the bot's chat with the one-time code in it, so Start is all there is to press; the code is beside it, for another device. */
function Pair({ kit, s, busy, change }: { kit: Kit; s: TelegramStatus; busy: boolean; change: Change }) {
  const { theme, compact, t, tr } = kit; const c = theme.colors;
  const open = s.code?.state === "open" ? s.pairing : null;
  const other = s.paired.length > 0, waiting = tr(other ? "telegram.setup.waitingThem" : "telegram.setup.waiting");
  if (!open) return <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
    <Text accessibilityRole={s.code ? "alert" : undefined} style={[t.meta, { flexShrink: 1 }]}>{tr(s.code?.state === "used-up" ? "telegram.setup.usedUp" : s.code ? "telegram.setup.expired" : "telegram.setup.youLater")}</Text>
    <Button theme={theme} compact={compact} kind="primary" title={tr("telegram.setup.newCode")} loading={busy} onPress={() => change({ action: "pair" })} testID="telegram-new-code" />
  </View>;
  return <View style={{ gap: 10 }}>
    <Text style={t.meta}>{tr(other ? "telegram.setup.someoneHint" : "telegram.setup.youHint")}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      {/* Someone else presses Start in their own Telegram: opening it in yours, already connected, would do nothing. */}
      <View testID="telegram-pair-open">{other ? <Button theme={theme} compact={compact} icon="Copy" title={tr("telegram.setup.copyLink")} onPress={() => copy(tr, open.link)} />
        : <Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title={tr("telegram.setup.start")} onPress={() => openLinkQuietly(open.link)} />}</View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Spinner color={c.foregroundMuted} size={12} label={waiting} />
        <Text style={t.meta}>{waiting}</Text>
      </View>
    </View>
    <Text style={t.meta}>{tr(other ? "telegram.setup.byCodeThem" : "telegram.setup.byCode", { bot: s.bot ?? "" })}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Text selectable accessibilityLabel={open.code.split("").join(" ")} testID="telegram-code" style={{ fontFamily: "monospace", fontSize: 28, lineHeight: 36, letterSpacing: 6, fontWeight: "700", color: c.foreground }}>{open.code}</Text>
      <Button theme={theme} compact={compact} icon="Copy" title={tr("slack.setup.copy")} onPress={() => copy(tr, open.code)} />
    </View>
    {s.code!.left !== null && <Text accessibilityRole="alert" style={[t.meta, { color: readable(c.statusWarning, c) }]}>{tr("telegram.setup.wrong", { count: s.code!.left })}</Text>}
  </View>;
}

/** Everything after setup: who it answers, the two switches, another token, what the chat is, Disconnect. */
function Details({ kit, s, refused, busy, change }: { kit: Kit; s: TelegramStatus; refused: boolean; busy: boolean; change: Change }) {
  const { theme, compact, t, tr } = kit;
  const act = useLineRpc(telegramActRpc, kit.host), KEY = lineKey(TELEGRAM, kit.host);
  const set = useOptimisticSetting({ queryKey: KEY, write: (input: Switched) => act(input), apply: (now: TelegramStatus, input: Switched) => input.action === "reactions" ? { ...now, reactions: input.enable_reactions } : { ...now, questions: input.enable_questions } });
  const row = (id: "reactions" | "questions", control: ReactNode) => <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}><Text style={t.label}>{tr(`telegram.${id}`)}</Text><Text style={t.meta}>{tr(`telegram.${id}Hint`)}</Text></View>
    {control}
  </View>;
  return <View style={{ gap: 14 }} testID="telegram-more">
    {!!s.paired.length && <View style={{ gap: 6 }}>
      <Text style={t.label}>{tr("telegram.people")}</Text>
      {/* Two people can share a name: Remove names the pairing by its time, never the person by name. */}
      {s.paired.map(p => <View key={`${p.name}:${p.at}`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={[t.body, { flex: 1, minWidth: 0 }]} numberOfLines={1}>{p.name}</Text>
        <Button theme={theme} compact={compact} title={tr("telegram.remove")} accessibilityLabel={`${tr("telegram.remove")}: ${p.name}`} disabled={busy} onPress={() => change({ action: "unpair", who: String(p.at) })} />
      </View>)}
      {!refused && !s.code && <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} title={tr("telegram.someoneElse")} loading={busy} onPress={() => change({ action: "pair" })} testID="telegram-someone" /></View>}
    </View>}
    {!!s.dropped && <Text style={t.meta}>{tr("telegram.dropped", { count: s.dropped })}</Text>}
    {row("reactions", <Switch theme={theme} compact={compact} label="" accessibilityLabel={tr("telegram.reactions")} hint={tr("telegram.reactionsHint")} value={s.reactions} onChange={on => set.mutate({ action: "reactions", enable_reactions: on })} />)}
    {row("questions", <Switch theme={theme} compact={compact} label="" accessibilityLabel={tr("telegram.questions")} hint={tr("telegram.questionsHint")} value={s.questions} onChange={on => set.mutate({ action: "questions", enable_questions: on })} />)}
    {!refused && <View style={{ gap: 6 }}>
      <Text style={t.label}>{tr("telegram.setup.box")}</Text>
      <Text style={t.meta}>{tr("telegram.replace")}</Text>
      <TokenBox kit={kit} />
    </View>}
    <Text style={t.meta}>{s.privacy}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Button theme={theme} compact={compact} kind="danger" title={tr("telegram.disconnect")} loading={busy} onPress={() => change({ action: "disconnect" })} testID="telegram-disconnect" />
      <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{tr("telegram.disconnectHint")}</Text>
    </View>
  </View>;
}
