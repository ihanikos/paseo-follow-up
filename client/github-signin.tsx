import type { ReactNode } from "react";
import { View } from "react-native";
import { Icon, SettingsAction, SettingsCard, copyText } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoutedRpc } from "./fleet";
import { Text, Pressable } from "./text";
import { Button, errorText, text, type Theme } from "./kit";
import { useText } from "./i18n";
import { Spinner } from "./motion";
import { BRAND_ICONS } from "./brand-icons";
import { OpenRow, Row, SettingsSection, SubBody, SubRow } from "./settings-rows";
import { readable } from "./theme";
import { notice } from "./toast-store";
import { openLinkQuietly } from "./open-link";
import { copy, useReadFailure } from "./slack-settings";
import { githubSignInRpc } from "../shared/contracts";
import { GITHUB_CLI_URL } from "../shared/github-setup";
import { GITHUB_DEVICE_URL, type GithubSignInView, type GithubStep } from "../shared/github-signin";

const KEY = ["follow-up", "github-signin"] as const;
/** While the login is looked at, while GitHub is asked, and while a gh installed or signed in elsewhere is waited for. */
const LOOKING_MS = 500, SOON_MS = 1_500, IDLE_MS = 5_000;

/** The login on this computer, read by Connections' section and by the row on Pull requests that leads to it. */
function useSignIn() {
  const call = useRoutedRpc(githubSignInRpc);
  const read = useQuery({
    queryKey: KEY, staleTime: 0, retry: false, refetchOnWindowFocus: true, queryFn: () => call({ action: "read" }),
    refetchInterval: q => {
      const v = q.state.data as GithubSignInView | undefined;
      return !v ? false : v.looking ? LOOKING_MS : v.step?.state === "code" || v.step?.state === "starting" ? SOON_MS : v.login === "missing" || v.login === "signed-out" || v.putBack || v.step?.state === "failed" ? IDLE_MS : false;
    },
  });
  return { call, read };
}

/** Settings → Pull requests, while no GitHub login works: one row to where that is fixed (Connections). */
export function GithubSignInLink({ open, theme, compact }: { open: () => void; theme: Theme; compact: boolean }) {
  const tr = useText();
  const login = (useSignIn().read.data as GithubSignInView | undefined)?.login;
  if (!login || login === "on") return null;
  return <SettingsSection title={tr("githubSignIn.section")} theme={theme} compact={compact}>
    <SettingsCard><SettingsAction label={login !== "no-token" ? tr("githubSignIn.off") : tr("githubSignIn.noToken")} hint={tr("githubSignIn.offHint")} actionLabel={tr("githubSignIn.openConnections")} onPress={open} /></SettingsCard>
  </SettingsSection>;
}

/**
 * Settings → Connections → GitHub (docs/prs.md#signing-in-from-settings): one row. Under Add while this computer has no
 * GitHub login that works: what is wrong and one button, then the one-time code under it. Nothing runs before Sign in
 * is pressed. Under Connected once one works, with its accounts and `children` (what Follow-up reads there) inside.
 */
export function GithubSignIn({ theme, compact, place, children }: { theme: Theme; compact: boolean; place: "connected" | "add"; children?: ReactNode }) {
  const tr = useText(); const c = theme.colors;
  const { call, read } = useSignIn(); const cache = useQueryClient();
  const act = useMutation({ mutationFn: (action: "check" | "start" | "cancel" | "add" | "restore") => call({ action }), onSuccess: v => cache.setQueryData(KEY, v), onError: e => notice(errorText(e)) });
  const v = read.data as GithubSignInView | undefined, why = useReadFailure(read);
  const look = { theme, compact }, mark = <Icon icon={BRAND_ICONS.github} size={15} color={c.foreground} />, title = tr("githubSignIn.section");
  if (!v) return place === "add" && why !== null ? <Row {...look} title={title} mark={mark} tone="warn" line={`${tr("githubSignIn.readFailed")} ${why}`} controls={<Button theme={theme} compact={compact} title={tr("githubSignIn.again")} loading={read.isFetching} onPress={() => void read.refetch()} />} /> : null;
  if (!v.login) return null;
  const step = v.step, on = v.login === "on";
  if (on !== (place === "connected")) return null;
  const names = v.accounts.join(", ");
  const fresh = step?.state === "done" && !step.add;
  if (on) return <OpenRow {...look} id="brief.github" title={title} mark={mark} tone="ok" testID={fresh ? "github-done" : "github-on"}
    line={fresh && step.login ? tr("githubSignIn.doneAs", { login: step.login }) : names ? tr("githubSignIn.onAs", { names }) : tr("githubSignIn.done")}>
    {!!names && <SubRow {...look} unlisted label={tr("githubSignIn.accounts")} hint={tr("githubSignIn.accountsHint", { names })} />}
    <Added theme={theme} compact={compact} v={v} call={call} press={act} />
    {children}
  </OpenRow>;
  const computer = v.computer ?? tr("githubSignIn.thisComputer");
  const starting = step?.state === "starting" || act.isPending && act.variables === "start";
  const start = () => act.mutate("start");
  /** One state: what is so, and its button. */
  const row = (id: string, words: { title?: string; hint: string }, button: { title: string; press: () => void; icon?: "ExternalLink"; primary?: boolean } | null, more?: { title: string; press: () => void }) =>
    <Row {...look} title={title} mark={mark} testID={`github-${id}`} tone={words.title ? "warn" : null} line={words.title ? `${words.title}. ${words.hint}` : words.hint} wide={!!more} controls={(button || more) && <>
      {more && <Button theme={theme} compact={compact} title={more.title} loading={act.isPending || v.looking} onPress={more.press} />}
      {button && <View testID="github-action"><Button theme={theme} compact={compact} kind="primary" icon={button.icon} title={button.title} loading={act.isPending && button.press === start} onPress={button.press} /></View>}
    </>} />;
  const again = { title: tr("githubSignIn.again"), press: start }, signIn = { title: tr("githubSignIn.action"), press: start }, check = { title: tr("githubSignIn.check"), press: () => act.mutate("check") };
  const body = () => {
    if (starting) return <Row {...look} title={title} mark={mark} testID="github-starting" line={tr("githubSignIn.starting")} controls={<Spinner color={c.foregroundMuted} size={14} label={tr("githubSignIn.starting")} />} />;
    if (step?.state === "code" && step.code) return <><Row {...look} title={title} mark={mark} line={tr("githubSignIn.enter")} /><SubBody {...look}><Code theme={theme} compact={compact} code={step.code} minutes={step.minutes ?? 1} first={step.add ? tr("githubSignIn.switchFirst") : names ? tr("githubSignIn.before", { names }) : ""} where={step.add ? tr("githubSignIn.addWhere", { computer }) : tr("githubSignIn.where", { computer })} busy={act.isPending} cancel={() => act.mutate("cancel")} /></SubBody></>;
    if (v.login === "missing") return row("missing", { title: tr("githubSignIn.missing"), hint: tr("githubSignIn.missingHint", { computer }) }, { title: tr("githubSignIn.install"), icon: "ExternalLink", press: () => openLinkQuietly(GITHUB_CLI_URL) }, check);
    if (v.login === "variable") return row("variable", { title: tr("githubSignIn.variable"), hint: tr("githubSignIn.variableHint", { computer }) }, null);
    if (step?.state === "expired") return row("expired", { title: tr("githubSignIn.expired"), hint: tr("githubSignIn.expiredHint") }, again);
    if (step?.state === "denied") return row("denied", { title: tr("githubSignIn.denied"), hint: tr("githubSignIn.deniedHint") }, again);
    if (step?.state === "offline") return row("offline", { title: tr("githubSignIn.offline"), hint: tr("githubSignIn.offlineHint", { computer }) }, again);
    if (step?.state === "failed") return row("failed", { title: tr("githubSignIn.failed"), hint: step.why ? tr("githubSignIn.failedHint", { why: step.why }) : tr("githubSignIn.failedQuiet") }, again);
    if (v.login === "no-token") return row("no-token", { title: tr("githubSignIn.noToken"), hint: v.keyring ? tr("githubSignIn.noTokenHint", { computer }) : tr("githubSignIn.noKeyringHint", { computer }) }, signIn, check);
    if (v.login === "refused") return row("refused", { title: tr("githubSignIn.refused"), hint: tr("githubSignIn.refusedHint") }, signIn);
    return row("signed-out", { hint: tr("githubSignIn.signedOutHint") }, signIn);
  };
  return <View testID="github-signin" accessibilityLiveRegion="polite">{body()}<Ours {...look} v={v} call={call} press={act} /></View>;
}

type Act = { mutate(action: "cancel" | "add" | "restore"): void; isPending: boolean; variables?: string };
/** The computer's own gh, still to be put back: the command, under the row that signs in as well as inside the one that works. */
function PutBack({ v, press, ...look }: { theme: Theme; compact: boolean; v: GithubSignInView; press: Act }) {
  const tr = useText(), command = v.putBack;
  if (!command) return null;
  return <SubRow {...look} unlisted testID="github-put-back" label={tr("githubSignIn.putBack")} hint={tr("githubSignIn.putBackHint", { computer: v.computer ?? tr("githubSignIn.thisComputer"), command })} below={<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
    <Button {...look} title={tr("githubSignIn.copyCommand")} onPress={() => copy(tr, command)} />
    <Button {...look} title={tr("githubSignIn.again")} loading={press.isPending && press.variables === "restore"} onPress={() => press.mutate("restore")} />
  </View>} />;
}

type Call = ReturnType<typeof useSignIn>["call"];
/** What there is of Follow-up's own, whether or not the computer's login works: the command still owed, then each account with Remove. */
function Ours({ v, call, press, ...look }: { theme: Theme; compact: boolean; v: GithubSignInView; call: Call; press: Act }) {
  const tr = useText(), cache = useQueryClient();
  const remove = useMutation({ mutationFn: (login: string) => call({ action: "remove", login }), onSuccess: x => cache.setQueryData(KEY, x), onError: e => notice(errorText(e)) });
  return <>
    <PutBack {...look} v={v} press={press} />
    {v.added.map(a => <SubRow key={a.login} {...look} unlisted testID={`github-added-${a.login}`} label={a.login} hint={a.why || tr(a.lost ? "githubSignIn.lost" : a.both ? "githubSignIn.both" : "githubSignIn.onlyFollowUp")}>
      <Button {...look} title={tr("githubSignIn.remove")} accessibilityLabel={tr("githubSignIn.removeLabel", { login: a.login })} loading={remove.isPending && remove.variables === a.login} disabled={remove.isPending} onPress={() => remove.mutate(a.login)} />
    </SubRow>)}
  </>;
}

/**
 * Inside the GitHub row (docs/prs.md#another-account): the accounts only Follow-up uses, each with Remove, and the row that adds one with
 * the same one-time code. While the computer's own gh is still to be put back, that comes first, with the command (PutBack).
 */
function Added({ theme, compact, v, call, press }: { theme: Theme; compact: boolean; v: GithubSignInView; call: Call; press: Act }) {
  const tr = useText(); const look = { theme, compact };
  const computer = v.computer ?? tr("githubSignIn.thisComputer"), step = v.step?.add ? v.step : null;
  const starting = step?.state === "starting" || press.isPending && press.variables === "add", old = v.canAdd === "old" || step?.state === "old";
  const said = old ? tr("githubSignIn.addOld", { computer }) : step?.state === "code" ? tr("githubSignIn.enter") : starting ? tr("githubSignIn.starting") : addEnded(tr, step, computer);
  return <>
    <Ours {...look} v={v} call={call} press={press} />
    {v.canAdd && <View accessibilityLiveRegion="polite"><SubRow {...look} fold="brief.github" testID="github-add" label={tr("githubSignIn.add")}
      hint={!said ? tr("githubSignIn.addHint") : said}
      below={step?.state === "code" && step.code && <Code {...look} code={step.code} minutes={step.minutes ?? 1} first={[tr("githubSignIn.switchFirst"), v.accounts.length ? tr("githubSignIn.has", { names: v.accounts.join(", ") }) : ""].join(" ").trim()} where={tr("githubSignIn.addWhere", { computer })} busy={press.isPending} cancel={() => press.mutate("cancel")} />}>
      {old ? <Button {...look} icon="ExternalLink" title={tr("githubSignIn.update")} onPress={() => openLinkQuietly(GITHUB_CLI_URL)} />
        : step?.state !== "code" && <Button {...look} title={tr("githubSignIn.addButton")} loading={starting} onPress={() => press.mutate("add")} />}
    </SubRow></View>}
  </>;
}
/** How the last try to add one ended, when it didn't: its row says it in the hint's place. */
function addEnded(tr: ReturnType<typeof useText>, step: GithubStep | null, computer: string): string | null {
  switch (step?.state) {
    case "already": return tr("githubSignIn.already", { login: step.login ?? "" });
    case "no-token": return tr("githubSignIn.addNoToken");
    case "expired": return `${tr("githubSignIn.expired")}. ${tr("githubSignIn.expiredHint")}`;
    case "denied": return `${tr("githubSignIn.denied")}. ${tr("githubSignIn.deniedHint")}`;
    case "offline": return `${tr("githubSignIn.offline")}. ${tr("githubSignIn.offlineHint", { computer })}`;
    case "failed": return `${tr("githubSignIn.failed")}. ${step.why ? tr("githubSignIn.failedHint", { why: step.why }) : tr("githubSignIn.failedQuiet")}`;
    default: return null;
  }
}

/** The one-time code: copied and taken to GitHub in one press, with the address beside it for another device. */
function Code({ theme, compact, code, minutes, first, where, busy, cancel }: { theme: Theme; compact: boolean; code: string; minutes: number; /** What to do on GitHub before the code. */ first?: string; /** Who uses the login, and where it is kept. */ where: string; busy: boolean; cancel: () => void }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const go = () => { void copyText(code).catch(() => notice(tr("githubSignIn.copyFailed"))); openLinkQuietly(GITHUB_DEVICE_URL); };
  const waiting = tr("githubSignIn.waiting");
  return <View testID="github-code-step" style={{ gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
      <Text selectable accessibilityLabel={code.split("").join(" ")} testID="github-code" style={{ fontFamily: "monospace", fontSize: 28, lineHeight: 36, letterSpacing: 4, fontWeight: "700", color: c.foreground }}>{code}</Text>
      <Button theme={theme} compact={compact} icon="Copy" title={tr("slack.setup.copy")} onPress={() => copy(tr, code)} />
    </View>
    {!!first && <Text testID="github-switch-first" style={t.body}>{first}</Text>}
    <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 10 : 12 }}>
      <View testID="github-open"><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title={tr("githubSignIn.open")} onPress={go} /></View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Spinner color={c.foregroundMuted} size={12} label={waiting} /><Text style={t.meta}>{waiting}</Text></View>
    </View>
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 4 }}>
        <Text style={t.meta}>{tr("githubSignIn.orOpen")}</Text>
        <Pressable accessibilityRole="link" onPress={() => openLinkQuietly(GITHUB_DEVICE_URL)} hitSlop={compact ? 12 : 6}><Text style={[t.meta, { color: readable(c.accent, c), textDecorationLine: "underline" }]}>{GITHUB_DEVICE_URL.replace("https://", "")}</Text></Pressable>
      </View>
      <Text style={t.meta}>{tr("githubSignIn.minutes", { count: minutes })}</Text>
    </View>
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12, gap: 6 }} testID="github-access">
      <Text style={t.meta}>{tr("githubSignIn.access")}</Text>
      <Text style={t.meta}>{where}</Text>
    </View>
    <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} title={tr("githubSignIn.cancel")} disabled={busy} onPress={cancel} /></View>
  </View>;
}
