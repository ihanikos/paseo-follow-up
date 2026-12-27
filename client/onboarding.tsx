import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { onboardingKey } from "./install-scope";
import { openLink } from "./open-link";
import { Animated, Easing, Platform, View, type ViewStyle, type ScrollView as NativeScrollView } from "react-native";
import { Pressable, Text } from "./text";
import { useSettings } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { useOptimisticSetting } from "./optimistic-setting";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { followSettingsRpc, onboardingChecksRpc, setFollowSettingsRpc, setOnboardingRpc, setUpdatesRpc, updatesRpc } from "../shared/contracts";
import { BRIEF_NUDGE_SETUP_HINT, displayPreferences, trustBypassEnabled } from "../shared/display";
import { QUESTION_MODES, QUESTION_MODE_RULES, questionPreferences, type QuestionMode } from "../shared/questions";
import { SETTINGS_CATEGORIES } from "../shared/settings-nav";
import { ROLE_COST, ROLE_INFO } from "../shared/agent-settings";
import { NEW_ICON, NEW_NAME } from "../shared/new-name";
import { isMac, searchShortcutOf, shortcutLabel } from "../shared/search-key";
import { ONBOARDING_STEPS, SEND_SKIP_LINE, applyFollowChange, autoSendWrites, checksSummary, mergeFollowWrites, finishSavesUpdates, setupChecks, type Check, type Checks, type OnboardingStep, type OnboardingView } from "../shared/onboarding";
import { Button, IconButton, errorText, text, type Theme } from "./kit";
import { useFeature } from "./features";
import { AfterDelay, SkeletonText, Spinner, skeletonColor, useReducedMotion } from "./motion";
import { raised, runningColor, tint, withAlpha, type Colors } from "./theme";
import { DoneBody, FooterLink, SETUP_TITLE, SetupShell, WelcomeBody, type DoneFact } from "./setup-dialog";
import { closeSetup, setupSession, useSetupSession } from "./setup-ui";
import { SendToPaseoCard, useSendToPaseo } from "./send-to-paseo";
import { SidebarSetup } from "./sidebar-rows";
import { WorksWellList, useWorksWell } from "./works-well";
import { setupSteps, stepOn, worksWellStepShown } from "../shared/works-well";
import { textNow, useText } from "./i18n";

/**
 * Getting started: the steps that take a fresh install to a configured Follow-up. Shown in Home's place while the
 * server says so (fresh install, or "Set up Follow-up again"), never forced on an existing install.
 * Every switch writes through the Settings screen's own RPC or settings document as it changes; the flow itself only
 * saves which step it's on, so a reload resumes there.
 */

export { onboardingKey };
const checksKey = ["follow-up", "onboarding-checks"];
const followKey = ["follow-up", "follow-settings"];

export { useOnboarding } from "./onboarding-read";

export type SetupDeps = {
  /** Opens Follow-up's settings, on a category when given (agents, brief, reviewers). */
  openSettings(category?: string): void;
  /** Opens Follow-up's Home (the done page's Go to Home). */
  openHome?(): void;
  /** The plugin's display name, for the welcome page. */
  name?: string;
  /** What's new, one click away on the welcome and done pages: the installed version and how to open the notes. */
  whatsNew?: { version: string; open(): void } | null;
};

export const TITLES: Record<OnboardingStep, string> = {
  intro: "Welcome",
  connect: "What Follow-up needs",
  choose: "What Follow-up may do on its own",
  sidebar: "In your sidebar",
  send: "Send to Paseo",
  // A key (invariant 473), read when shown: Home's Finish setup line names it too.
  get works() { return textNow()("onboarding.worksWell.title"); },
};
/** One line under each page's title: what the page is for. */
const LEADS: Record<Exclude<OnboardingStep, "intro">, string> = {
  connect: "Follow-up uses what's already on the computer running Paseo. Nothing here installs anything for you.",
  choose: "Each choice saves at once, and each says what it costs. Settings has them all, with the rest.",
  sidebar: "What Follow-up adds to Paseo's sidebar. Each switch saves at once; Settings → Display has the same.",
  send: "Optional: see Follow-up on your pull requests in Chrome.",
  works: "",
};

/**
 * Setup (setup-pages-one-job-each, invariant 435): the welcome page (what Follow-up is and adds), Connect (the checks),
 * Choose (what it may do on its own), then the done page. Back and Continue move between them; X puts setup away to
 * come back to; Skip setup leaves it with the defaults, on every screen size.
 */
export function Setup({ theme, compact, view, deps, open = true, onRefused }: { theme: Theme; compact: boolean; view: OnboardingView; deps: SetupDeps; open?: boolean; onRefused?: () => void }) {
  const c = theme.colors; const t = text(c);
  const act = useRpc(setOnboardingRpc); const cache = useQueryClient(); const toast = useToast();
  const [saved, setStep] = useState<OnboardingStep>(view.step);
  const scroll = useRef<NativeScrollView>(null);
  const follow = useFollowSettings();
  // Checks start on the first frame so Connect usually opens with its answers in. One cached call, never polled.
  const checks = useChecks();
  const updates = useUpdatesView();
  const writeUpdates = useRpc(setUpdatesRpc);
  // Works well with, the last step, only while a recommended plugin isn't installed (shared/works-well.ts).
  const works = useWorksWell();
  const tr = useText();
  // On the step with a plugin missing: it stays after the last install, so the Installed result stays in view.
  const keepWorks = useRef(false);
  if (saved === "works" && works.data && worksWellStepShown(works.data)) keepWorks.current = true;
  const steps = setupSteps(works.data, keepWorks.current);
  const step = stepOn(steps, saved);
  const index = steps.indexOf(step);
  const move = useMutation({
    mutationFn: (input: Parameters<typeof act>[0]) => act(input),
    // Every answer goes in the cache, so the popup opened again (Finish setup) starts on the step it was left on.
    onSuccess: next => cache.setQueryData(onboardingKey, next),
    onError: error => toast.error(errorText(error)),
  });
  const go = (next: OnboardingStep) => { setStep(next); scroll.current?.scrollTo({ y: 0, animated: false }); move.mutate({ action: "step", step: next }); };
  // Finish holds the done page up: the server already says setup is over, so the session keeps it (setup-ui.ts). The
  // Updates row's choice goes on record first when nothing was saved yet (finishSavesUpdates: never a silent write).
  const finish = async () => {
    setupSession.set({ done: true });
    if (finishSavesUpdates(updates.data)) await writeUpdates({ mode: updates.data!.mode }).then(next => cache.setQueryData(updatesKey, next), () => undefined);
    move.mutate({ action: "finish" }, { onError: () => setupSession.set({ done: false }) });
  };
  const ui = useSetupSession();
  // Close puts the popup away to come back to: say where it went, once, in words (the a11y hint says the same).
  const closeUi = () => {
    // Close is the host's (setup-never-shows-twice): put away on every device, not only this one.
    // A finished setup reopened by Set up again goes back to finished: nothing to come back to, so no Finish setup line.
    if (view.reopened) {
      cache.setQueryData<OnboardingView>(onboardingKey, v => v && { ...v, show: false, reopened: false });
      move.mutate({ action: "close" });
      return;
    }
    closeSetup(); cache.setQueryData<OnboardingView>(onboardingKey, v => v && { ...v, closed: true }); move.mutate({ action: "close" });
    toast.show("Setup stays where you left it. Finish setup on Home opens it again."); };
  const closeDone = () => { setupSession.set({ done: false }); deps.openHome?.(); };
  const leaveTo = (category: string) => { setupSession.set({ done: false }); deps.openSettings(category); };
  const skip = () => move.mutate({ action: "skip" }, { onSuccess: () => toast.show("Setup skipped: the defaults stay. Set it up any time from Follow-up settings, General.") });
  const last = index === steps.length - 1;
  const failing = step === "connect" && checks.data ? checksSummary(setupChecks(checks.data.checks)).state === "fail" : false;
  // What's new only for someone who has used Follow-up before: a first install has nothing "new" yet.
  const firstInstall = view.install === "fresh" && !view.reopened;

  const gh0 = checks.data?.checks.find(row => row.id === "gh");
  const send = useSendToPaseo({ cachedOnly: true });
  const followed = follow.data?.workspaces.filter(w => w.enable_tracking && !w.optedOut).length ?? 0;
  const mode = updates.data?.mode;
  const facts: DoneFact[] = [
    { icon: "Radar", tone: "success", line: followed ? `Following ${followed} workspace${followed === 1 ? "" : "s"}` : "Following the next workspace you create" },
    { icon: "Send", line: follow.data?.enable_auto_sends_default ? "Fixes go to the agent on their own, once it's idle" : "Fixes wait for your click" },
    { icon: "GitPullRequest", tone: gh0?.state === "ok" ? "success" : "muted", line: gh0?.state === "ok" ? "GitHub connected: Follow-up follows your PRs" : "GitHub not signed in: pull requests aren't followed until you sign in" },
    ...mode ? [{ icon: "CircleArrowUp", line: mode === "auto" ? "Updates install on their own when no agent is busy" : mode === "notify" ? "Follow-up tells you when an update is out" : "Updates are off" }] : [],
    // Only when it works: a setup that skipped it says nothing about it (never a nag).
    ...send.data?.state === "working" ? [{ icon: "Globe", tone: "success" as const, line: "Send to Paseo paired: your PRs show their workspace in Chrome" }] : [],
  ];
  const whatsNewLink = deps.whatsNew && !firstInstall && <FooterLink theme={theme} compact={compact} icon="Gift" title={compact ? "What's new" : `What's new in ${deps.whatsNew.version}`} hint={tr("onboarding.footer.whatsNewHint")} onPress={deps.whatsNew.open} />;
  if (ui.done) return <SetupShell theme={theme} compact={compact} open={open} onRefused={onRefused} page={{ kind: "cover" }} onClose={closeDone} scrollRef={scroll}
    footer={<>{whatsNewLink}<View style={{ flex: 1 }} /><Button theme={theme} compact={compact} grow={compact} kind="primary" title={compact ? "Done" : "Go to Home"} onPress={closeDone} /></>}>
    <StepFade key="done" style={{}}><DoneBody theme={theme} compact={compact} facts={facts} following={followed > 0}>
      <TryNext theme={theme} compact={compact} />
      <MoreToTurnOn theme={theme} compact={compact} open={leaveTo} />
    </DoneBody></StepFade>
  </SetupShell>;
  const skipLink = <FooterLink theme={theme} compact={compact} title={compact ? "Skip" : "Skip setup"} hint="Leaves setup with the defaults. Every setting keeps its current value." onPress={skip} />;
  if (step === "intro") return <SetupShell theme={theme} compact={compact} open={open} onRefused={onRefused} page={{ kind: "cover" }} onClose={closeUi} scrollRef={scroll}
    footer={<>{whatsNewLink || skipLink}<View style={{ flex: 1 }} />
      {!compact && <Text style={[t.meta, { marginRight: 4 }]}>{view.holdsAutoSends ? "About two minutes. Fixes don't go to agents until you finish." : "About two minutes."}</Text>}
      <Button theme={theme} compact={compact} grow={compact} kind="primary" title="Start" accessibilityHint={view.holdsAutoSends ? "About two minutes. Fixes don't go to agents until you finish." : "About two minutes."} onPress={() => go(steps[1])} /></>}>
    <StepFade key="intro" style={{}}>
      <WelcomeBody theme={theme} compact={compact} name={deps.name ?? "Follow-up"} />
      {compact && <Text style={[t.meta, { marginTop: 16, paddingHorizontal: 2 }]}>{view.holdsAutoSends ? "About two minutes. Fixes don't go to agents until you finish." : "About two minutes."}</Text>}
    </StepFade>
  </SetupShell>;
  return <SetupShell theme={theme} compact={compact} open={open} onRefused={onRefused} page={{ kind: "step", index: index - 1, count: steps.length - 1 }} onClose={closeUi} scrollRef={scroll}
    footer={<>
      {/* The last step's Finish already leaves; its intro already says it's optional. */}
      {!last && skipLink}
      <View style={{ flex: 1 }} />
      {step === "send" && !compact && send.data?.state !== "working" && <Text style={[t.meta, { flexShrink: 1, textAlign: "right", marginRight: 4 }]}>{SEND_SKIP_LINE}</Text>}
      {compact ? <IconButton theme={theme} compact icon="ChevronLeft" label="Back" onPress={() => go(steps[index - 1])} />
        : <Button theme={theme} kind="ghost" icon="ChevronLeft" title="Back" onPress={() => go(steps[index - 1])} />}
      <Button theme={theme} compact={compact} grow={compact} kind="primary" icon={last ? "Check" : undefined}
        title={last ? "Finish" : failing ? "Continue anyway" : "Continue"} loading={last && move.isPending}
        onPress={() => last ? void finish() : go(steps[index + 1])} />
    </>}>
    <StepFade key={step} style={{ gap: compact ? 14 : 16 }}>
      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600" }}>{TITLES[step]}</Text>
        <Text style={[t.body, { color: c.foregroundMuted }]}>{step === "works" ? tr("onboarding.worksWell.lead") : LEADS[step as Exclude<OnboardingStep, "intro">]}</Text>
      </View>
      {step === "connect" ? <ChecksStep theme={theme} compact={compact} checks={checks} deps={deps} />
        : step === "choose" ? <ChooseStep theme={theme} compact={compact} held={view.holdsAutoSends} install={view.install} updates={updates} />
        : step === "sidebar" ? <SidebarSetup theme={theme} compact={compact} preview />
        : step === "works" ? <WorksWellList theme={theme} compact={compact} />
        : <SendStep theme={theme} compact={compact} />}
      {step === "send" && compact && send.data?.state !== "working" && <Text style={t.meta}>{SEND_SKIP_LINE}</Text>}
    </StepFade>
  </SetupShell>;
}

/** Step change: a short fade and rise; reduced motion gets the content at once. */
function StepFade({ children, style }: { children: ReactNode; style: ViewStyle | ViewStyle[] }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  // Follows `reduced`: if the setting arrives (or changes) mid-fade, the content snaps into place.
  useEffect(() => {
    if (reduced) { v.setValue(1); return; }
    const animation = Animated.timing(v, { toValue: 1, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" });
    animation.start();
    return () => animation.stop();
  }, [reduced]);
  return <Animated.View style={[style as ViewStyle, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }]}>{children}</Animated.View>;
}

function useFollowSettings() {
  const read = useRpc(followSettingsRpc);
  return useQuery({ queryKey: followKey, queryFn: () => read({}) });
}
function useChecks() {
  const read = useRpc(onboardingChecksRpc);
  const pendingSince = useRef(0);
  // While Paseo is still loading a provider, ask again every few seconds (fresh), at most a minute; never otherwise.
  return useQuery({ queryKey: checksKey, queryFn: () => read(pendingSince.current ? { fresh: true } : {}), staleTime: 60_000, refetchOnWindowFocus: false, retry: false,
    refetchInterval: q => {
      const pending = !!(q.state.data as Checks | undefined)?.checks.some(row => row.state === "pending" && row.id.startsWith("provider-"));
      if (!pending) { pendingSince.current = 0; return false; }
      pendingSince.current ||= Date.now();
      return Date.now() - pendingSince.current < 60_000 ? 3000 : false;
    } });
}

const Panel = ({ c, children }: { c: Colors; children: ReactNode }) =>
  <View style={{ ...raised(c), borderRadius: 10, backgroundColor: c.surface1, overflow: "hidden" }}>{children}</View>;

// ---------- 1. what it is ----------

// ---------- 2. checks ----------

function ChecksStep({ theme, compact, checks, deps }: { theme: Theme; compact: boolean; checks: ReturnType<typeof useChecks>; deps: SetupDeps }) {
  const c = theme.colors; const t = text(c);
  const read = useRpc(onboardingChecksRpc); const cache = useQueryClient();
  const again = useMutation({ mutationFn: () => read({ fresh: true }), onSuccess: data => cache.setQueryData(checksKey, data) });
  const busy = checks.isPending || again.isPending;
  const rows = checks.data ? setupChecks(checks.data.checks) : null;
  const summary = rows ? checksSummary(rows) : null;
  return <View style={{ gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {/* First read: the line's shape; a re-check keeps the last line while Check again spins (invariant 819). */}
      {summary ? <Text style={[t.meta, { flex: 1 }]}>{summary.line}</Text> : <View style={{ flex: 1 }}>{busy && <AfterDelay><SkeletonText lines={1} lineHeight={t.meta.lineHeight} color={skeletonColor(c)} widths={["42%"]} label="Checking your setup" /></AfterDelay>}</View>}
      <Button theme={theme} compact={compact} kind="secondary" icon="RefreshCw" title="Check again" loading={again.isPending} disabled={busy} onPress={() => again.mutate()} />
    </View>
    {(checks.error || again.error) && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{errorText(checks.error ?? again.error)}</Text>}
    <Panel c={c}>
      {rows ? rows.map((row, i) => <CheckRow key={row.id} theme={theme} compact={compact} row={row} first={i === 0} checking={again.isPending} deps={deps} />)
        : ["GitHub", "Claude", "Codex", "Agent tools"].map((label, i) => <CheckRow key={label} theme={theme} compact={compact} first={i === 0} checking deps={deps} row={{ id: label, label, state: "pending", detail: "", fix: null }} />)}
    </Panel>
    {summary?.state === "fail" && <Text style={t.meta}>You can continue anyway. Following and Needs you work without what's missing; each row says what it affects.</Text>}
  </View>;
}

const GLYPH: Record<Check["state"], string> = { ok: "CircleCheck", warn: "CircleAlert", fail: "CircleX", pending: "CircleDashed", off: "CircleMinus" };
function CheckRow({ theme, compact, row, first, checking, deps }: { theme: Theme; compact: boolean; row: Check; first: boolean; checking: boolean; deps: SetupDeps }) {
  const c = theme.colors; const t = text(c); const toast = useToast();
  // The row that blocks everything (no provider at all) opens with its fix; optional and note rows fold theirs.
  const [open, setOpen] = useState(row.id === "providers");
  const folds = row.state === "warn" || row.state === "off";
  const color = row.state === "ok" ? c.statusSuccess : row.state === "warn" ? c.statusWarning : row.state === "fail" ? c.statusDanger : c.foregroundMuted;
  return <View accessibilityLabel={row.detail ? `${row.label}: ${row.detail}` : row.label} style={{ flexDirection: "row", gap: 10, paddingHorizontal: compact ? 14 : 16, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ paddingTop: 1 }}>{checking ? <Spinner color={c.foregroundMuted} size={16} /> : <Icon name={GLYPH[row.state]} size={16} color={color} />}</View>
    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
      <Text style={t.label}>{row.label}</Text>
      {row.detail ? <Text style={t.meta}>{row.detail}</Text> : <SkeletonText lines={1} lineHeight={t.meta.lineHeight} color={skeletonColor(c)} widths={[(["56%", "64%", "48%", "60%"] as const)[row.label.length % 4]]} label="" />}
      {row.fix && folds && !open && <Pressable accessibilityRole="button" accessibilityState={{ expanded: false }} onPress={() => setOpen(true)} style={{ minHeight: compact ? 44 : 28, justifyContent: "center", alignSelf: "flex-start" }}>
        <Text style={[t.meta, { color: c.foreground, textDecorationLine: "underline" }]}>{row.state === "off" ? "How to turn it on" : "How to fix"}</Text>
      </Pressable>}
      {row.fix && (!folds || open) && <View style={{ gap: 6, marginTop: 4 }}>
        <Text style={[t.meta, { color: c.foreground }]}>{row.fix.text}</Text>
        {row.fix.url && <Button theme={theme} compact={compact} kind="ghost" icon="ExternalLink" title="Get the GitHub CLI" accessibilityLabel={`Get the GitHub CLI at ${row.fix.url}`} onPress={() => { void openLink(row.fix!.url!).catch(() => toast.error("Couldn't open the link here")); }} />}
        {row.fix.command && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%", paddingLeft: 10, borderRadius: 6, backgroundColor: c.surface2 }}>
          <Text selectable numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: Platform.OS === "ios" ? "Menlo" : "ui-monospace, SFMono-Regular, Menlo, monospace" }}>{row.fix.command}</Text>
          <IconButton theme={theme} compact={compact} icon="Copy" label={`Copy ${row.fix.command}`} onPress={() => { void copyText(row.fix!.command!).then(() => toast.show("Copied", { variant: "success" }), () => toast.error("Couldn't copy here")); }} />
        </View>}
        {row.fix.settings && <Button theme={theme} compact={compact} kind="ghost" icon="Settings" title={row.id === "gh" ? "Sign in to GitHub" : "Open Settings → Agents"} onPress={() => deps.openSettings(row.fix!.settings!)} />}
      </View>}
    </View>
  </View>;
}

// ---------- 3. what it does on its own ----------

function SwitchRow({ theme, compact, label, hint, value, onChange, disabled, first, children }: { theme: Theme; compact: boolean; label: string; hint: string; value: boolean | null; onChange: (v: boolean) => void; disabled?: boolean; first?: boolean; children?: ReactNode }) {
  const c = theme.colors; const t = text(c);
  const on = !!value;
  return <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: on, disabled: disabled || value === null }} aria-checked={on} accessibilityLabel={label} accessibilityHint={hint}
      disabled={disabled || value === null} onPress={() => onChange(!on)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: compact ? 14 : 16, paddingVertical: 12, minHeight: compact ? 56 : 48, backgroundColor: pressed ? c.surface2 : "transparent" })}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={t.label}>{label}</Text>
        <Text style={t.meta}>{hint}</Text>
      </View>
      <View style={{ width: 36, height: 22, borderRadius: 11, padding: 2, backgroundColor: on ? c.accent : c.surface2, borderWidth: on ? 0 : 1, borderColor: c.border, justifyContent: "center", opacity: value === null ? 0.4 : 1 }}>
        <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: on ? c.accentForeground : c.foregroundMuted, alignSelf: on ? "flex-end" : "flex-start" }} />
      </View>
    </Pressable>
    {children}
  </View>;
}

/** A group's quiet heading inside the step: what its switches touch. */
function GroupTitle({ c, title, line }: { c: Colors; title: string; line?: string }) {
  const t = text(c);
  return <View style={{ gap: 2, paddingHorizontal: 2 }}>
    <Text accessibilityRole="header" style={[t.label, { color: c.foreground }]}>{title}</Text>
    {line && <Text style={t.meta}>{line}</Text>}
  </View>;
}

/** A choice of two or three, drawn as buttons in a row (a dropdown inside the popup would be cut off by its frame). */
function ChoiceRow<V extends string>({ theme, compact, label, hint, value, options, onChange, disabled, first }: { theme: Theme; compact: boolean; label: string; hint: string; value: V | null; options: readonly { value: V; label: string }[]; onChange: (v: V) => void; disabled?: boolean; first?: boolean }) {
  const c = theme.colors; const t = text(c);
  return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 8, paddingHorizontal: compact ? 14 : 16, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ gap: 2 }}>
      <Text style={t.label}>{label}</Text>
      <Text style={t.meta}>{hint}</Text>
    </View>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {options.map(choice => {
        const on = choice.value === value;
        return <Pressable key={choice.value} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: disabled || value === null }} aria-checked={on} disabled={disabled || value === null}
          onPress={() => { if (!on) onChange(choice.value); }}
          style={state => ({ minHeight: compact ? 40 : 30, justifyContent: "center", paddingHorizontal: 12, borderRadius: 7, borderWidth: 1,
            borderColor: on ? c.accent : c.border, backgroundColor: on ? withAlpha(c.accent, 0.14) : (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent", opacity: value === null ? 0.5 : 1 })}>
          <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: compact ? 14 : 13, fontWeight: on ? "600" : "500" }}>{choice.label}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

const updatesKey = ["follow-up", "updates"];
function useUpdatesView() {
  const read = useRpc(updatesRpc);
  return useQuery({ queryKey: updatesKey, queryFn: () => read({}), staleTime: 30_000 });
}

/** The Updates row's two plain choices; Off stays in Settings, and shows here only when it's the saved one. */
const UPDATE_CHOICES = [{ value: "auto", label: "Install automatically" }, { value: "notify", label: "Tell me first" }] as const;

/**
 * Choose (invariant 435): only what Follow-up may do on its own, each row one switch or choice with its cost in one
 * sentence. With your agents: the things that send turns to agents or answer for them. In the background: what it reads
 * and runs without a click, and updates. Every row writes what Settings writes (CHOICE_WRITES).
 */
function ChooseStep({ theme, compact, held, install, updates }: { theme: Theme; compact: boolean; held: boolean; install: OnboardingView["install"]; updates: ReturnType<typeof useUpdatesView> }) {
  const c = theme.colors; const t = text(c);
  const tr = useText();
  const follow = useFollowSettings(); const write = useRpc(setFollowSettingsRpc); const cache = useQueryClient(); const toast = useToast();
  const display = useSettings(displayPreferences);
  const questions = useSettings(questionPreferences);
  const summaries = useFeature("summaries");
  const writeUpdates = useRpc(setUpdatesRpc);
  // a-click-draws-in-its-frame (invariant 1143): each switch flips in the click's frame; several writes go as one.
  type FollowData = NonNullable<typeof follow.data>; type FollowWrite = Parameters<typeof write>[0];
  const change = useOptimisticSetting({
    queryKey: followKey, write: (inputs: FollowWrite[]) => write(mergeFollowWrites(inputs) as FollowWrite),
    apply: (data: FollowData, inputs: FollowWrite[]) => applyFollowChange(data, mergeFollowWrites(inputs)),
    onSuccess: () => void cache.invalidateQueries({ queryKey: ["follow-up", "project-settings"] }),
  });
  const updateMode = useOptimisticSetting({ queryKey: updatesKey, write: (mode: "auto" | "notify") => writeUpdates({ mode }), apply: (v: NonNullable<typeof updates.data>, mode: "auto" | "notify") => ({ ...v, mode }) });
  const data = follow.data;
  const list = data?.workspaces ?? [];
  const followed = list.filter(w => w.enable_tracking && !w.optedOut).length;
  const values = display.status === "ready" ? display.values : null;
  const saveDisplay = (patch: Partial<typeof displayPreferences.schema._output>) => {
    if (display.status !== "ready") return;
    void display.save({ ...display.values, ...patch }, display.revision).catch(e => toast.error(errorText(e)));
  };
  const mode = updates.data?.mode ?? null;
  const updateOptions = mode === "off" ? [...UPDATE_CHOICES, { value: "off", label: "Off" } as const] : UPDATE_CHOICES;
  return <View style={{ gap: compact ? 14 : 18 }}>
    <View style={{ gap: 8 }}>
      <GroupTitle c={c} title="With your agents" line="What Follow-up sends to your agents, or answers for them." />
      {follow.error && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{errorText(follow.error)}</Text>}
      <Panel c={c}>
        <SwitchRow first theme={theme} compact={compact} label="Send fixes to agents" value={data?.enable_auto_sends_default ?? null}
          hint={`Review comments and failed checks that arrive go to the agent that made the PR once it's idle. Each fix is one turn of that agent.${held ? " Nothing goes until you finish setup." : ""}`}
          onChange={v => change.mutate(autoSendWrites(v, list))} />
        <SwitchRow theme={theme} compact={compact} label="Ask agents what they need from you" value={values ? values.enable_brief_nudge !== false : null}
          hint={BRIEF_NUDGE_SETUP_HINT}
          onChange={v => saveDisplay({ enable_brief_nudge: v })} />
        <SwitchRow theme={theme} compact={compact} label="Approve prompts for agents with full access" value={values ? trustBypassEnabled(values, install) : null}
          hint="Agents you started in Bypass (Claude Code) or Full access (Codex) still stop on some tool prompts. Follow-up approves those and logs each one. Questions and plan approvals still come to you."
          onChange={v => saveDisplay({ enable_trust_bypass: v })} />
        <ChoiceRow<QuestionMode> theme={theme} compact={compact} label="While a question waits for you"
          hint={questions.status === "ready" ? QUESTION_MODE_RULES[questions.values.mode].hint : "What agents do after they ask you something, until you answer."}
          value={questions.status === "ready" ? questions.values.mode : null} disabled={questions.status === "ready" && questions.saving}
          options={QUESTION_MODES.map(m => ({ value: m, label: QUESTION_MODE_RULES[m].label }))}
          onChange={mode => { if (questions.status === "ready") void questions.save({ ...questions.values, mode }, questions.revision).catch(e => toast.error(errorText(e))); }} />
      </Panel>
    </View>
    <View style={{ gap: 8 }}>
      <GroupTitle c={c} title="In the background" line="What it reads and runs without a click." />
      <Panel c={c}>
        <SwitchRow first theme={theme} compact={compact} label="Follow every workspace" value={data?.enable_follow_every ?? null}
          hint={list.length ? `New and existing workspaces: ${followed} followed now. Reading pull requests costs no model usage.` : "Every workspace, from the first one you create. Reading pull requests costs no model usage."}
          onChange={v => change.mutate([{ enable_follow_every: v }])} />
        <SwitchRow theme={theme} compact={compact} label="Summaries" value={summaries.on} disabled={summaries.busy}
          hint={`${ROLE_INFO.about.does} ${ROLE_COST.about}`}
          onChange={v => summaries.set(v)} />
        <ChoiceRow theme={theme} compact={compact} label="Updates" value={mode}
          hint={[mode === "auto" ? "New versions install on their own when no agent is busy. Checked about every 6 hours." : mode === "off" ? "Follow-up doesn't check for new versions." : "Follow-up says when a new version is out, and you install it.", mode && mode !== "off" && updates.data?.catalog ? tr("settings.pluginList.hint") : null].filter(Boolean).join(" ")}
          options={updateOptions} onChange={m => { if (m !== "off") updateMode.mutate(m); }} />
      </Panel>
    </View>
  </View>;
}

/**
 * Send to Paseo's page (invariant 451): what it is, why you'd want it and what it installs, in plain words, then the
 * real setup with Settings' own card (each state says what's next). Moving on without it installs nothing.
 */
function SendStep({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c);
  const lines = [
    { icon: "GitPullRequest", line: "On a pull request's GitHub page in Chrome, it shows which workspace and agent own it, and what they need." },
    { icon: "ArrowUpRight", line: "One button takes you back to that agent in Paseo, or sends it an instruction from the page." },
    { icon: "Package", line: "It adds a small Paseo plugin and a Chrome extension you pair with this Paseo." },
  ];
  return <View style={{ gap: compact ? 14 : 16 }}>
    <View style={{ gap: 8, paddingHorizontal: 2 }}>
      {lines.map(r => <View key={r.icon} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
        <View style={{ paddingTop: 2 }}><Icon name={r.icon} size={14} color={c.foregroundMuted} /></View>
        <Text style={[t.body, { flex: 1, color: c.foreground }]}>{r.line}</Text>
      </View>)}
    </View>
    <SendToPaseoCard theme={theme} compact={compact} pitch={false} />
  </View>;
}

/** The done page's first things to try: Home, the pill and search. Words only: the footer's Go to Home is the action. */
function TryNext({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  const display = useSettings(displayPreferences);
  const key = !compact && display.status === "ready" ? shortcutLabel(searchShortcutOf(display.values.search_shortcut), isMac()) : null;
  const rows = [
    { icon: "House", line: "Home lists every workspace, what needs you first." },
    { icon: "MessageSquare", line: "In a chat, the pill above the message box says when that agent needs you." },
    { icon: "Search", line: key ? `Search every workspace from anywhere with ${key}.` : "Search every workspace from Home's search field." },
  ];
  return <View style={{ gap: 8 }}>
    <Text accessibilityRole="header" style={[t.label, { color: c.foreground, paddingHorizontal: 2 }]}>Try next</Text>
    <View style={{ gap: 8, paddingHorizontal: 2 }}>
      {rows.map(r => <View key={r.icon} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
        <View style={{ paddingTop: 2 }}><Icon name={r.icon} size={14} color={c.foregroundMuted} /></View>
        <Text style={[t.meta, { flex: 1 }]}>{r.line}</Text>
      </View>)}
    </View>
  </View>;
}

/**
 * More you can turn on (invariant 435): the optional features setup leaves out, one row each. A row opens its own spot in
 * Settings and leaves setup. The sidebar and Send to Paseo have their own pages now (invariant 451), so they aren't here.
 */
/** The row's icon is its Settings category's, so the two never differ. */
const categoryIcon = (id: string) => SETTINGS_CATEGORIES.find(c => c.id === id)?.icon ?? "Settings2";

function MoreToTurnOn({ theme, compact, open }: { theme: Theme; compact: boolean; open: (category: string) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const rows: { icon: string; title: string; line: string; category: string }[] = [
    { icon: NEW_ICON, title: NEW_NAME, line: "Start an agent on an issue, a pull request or your own words. It costs only the turns of the agent it starts.", category: "new" },
    { icon: "Sparkles", title: "Assistant", line: "One agent you ask about all your workspaces. It starts only when you click Start on Home.", category: "agents" },
    { icon: categoryIcon("brief"), title: "Sources", line: "Connect Slack, Linear or your calendar so Follow-up can rank what matters. A few small model calls a day.", category: "brief" },
  ];
  const row = (key: string, icon: string, title: string, line: string, onPress: () => void, first: boolean, hint: string) =>
    <Pressable key={key} accessibilityRole="button" accessibilityLabel={title} accessibilityHint={hint} onPress={onPress}
      style={state => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: compact ? 14 : 16, paddingVertical: 11, minHeight: compact ? 56 : 0, borderTopWidth: first ? 0 : 1, borderTopColor: c.border,
        backgroundColor: (state as { pressed?: boolean }).pressed ? c.surface2 : (state as { hovered?: boolean }).hovered ? withAlpha(c.foreground, 0.03) : "transparent" })}>
      <Icon name={icon} size={16} color={c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={t.label}>{title}</Text>
        <Text style={t.meta}>{line}</Text>
      </View>
      <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />
    </Pressable>;
  return <View style={{ gap: 8 }}>
    <Text accessibilityRole="header" style={[t.label, { color: c.foreground, paddingHorizontal: 2 }]}>More you can turn on</Text>
    <Panel c={c}>
      {rows.map((r, i) => row(r.category + r.title, r.icon, r.title, r.line, () => open(r.category), i === 0, "Opens its place in Follow-up settings"))}
    </Panel>
  </View>;
}

// ---------- existing installs ----------

/** The one quiet line an existing install sees on Home, for a day at most. */
export function SetupOffer({ theme, compact, view }: { theme: Theme; compact: boolean; view: OnboardingView | undefined }) {
  const c = theme.colors; const t = text(c);
  const act = useRpc(setOnboardingRpc); const cache = useQueryClient(); const toast = useToast();
  const run = useMutation({ mutationFn: (action: "restart" | "dismiss-offer") => act({ action }), onSuccess: next => cache.setQueryData(onboardingKey, next), onError: e => toast.error(errorText(e)) });
  if (!view?.offer) return null;
  // Phones: one row in the list's gutter. A title and one meta line that never wrap; the row opens setup, the ✕ beside
  // it dismisses. No second row of buttons under the text.
  if (compact) return <View style={{ flexDirection: "row", alignItems: "center", marginHorizontal: 16, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Open setup" accessibilityHint="A two-minute setup that checks GitHub and shows what Follow-up does on its own" disabled={run.isPending}
      onPress={() => run.mutate("restart")}
      style={state => ({ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 56, paddingLeft: 14, paddingRight: 4, paddingVertical: 10, borderTopLeftRadius: 10, borderBottomLeftRadius: 10, backgroundColor: state.pressed ? c.surface2 : "transparent" })}>
      {run.isPending && run.variables === "restart" ? <Spinner color={c.foregroundMuted} size={14} label="Opening setup" /> : <Icon name="ListChecks" size={16} color={c.foregroundMuted} />}
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={text(c, true).label}>Two-minute setup</Text>
        <Text numberOfLines={1} style={text(c, true).meta}>Checks GitHub, shows what runs on its own</Text>
      </View>
    </Pressable>
    <IconButton theme={theme} compact icon="X" label="Dismiss the setup offer" onPress={() => run.mutate("dismiss-offer")} />
  </View>;
  return <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 6 : 10, marginHorizontal: compact ? 12 : 16, paddingLeft: 12, paddingRight: 4, paddingVertical: 4, borderRadius: 8, backgroundColor: c.surface1 }}>
    <View style={{ flex: compact ? undefined : 1, flexDirection: "row", alignItems: "center", gap: 8, paddingTop: compact ? 8 : 0 }}>
      <Icon name="ListChecks" size={14} color={c.foregroundMuted} />
      <Text style={[t.meta, { flex: 1 }]}>Follow-up has a two-minute setup that checks GitHub and shows what it does on its own.</Text>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2, justifyContent: compact ? "flex-end" : undefined }}>
      <Button theme={theme} compact={compact} kind="ghost" title="Open setup" loading={run.isPending && run.variables === "restart"} onPress={() => run.mutate("restart")} />
      <IconButton theme={theme} compact={compact} icon="X" label="Dismiss the setup offer" onPress={() => run.mutate("dismiss-offer")} />
    </View>
  </View>;
}

/** Settings and ⌘K: "Set up Follow-up again" starts the flow from the top and shows it on Home. */
export function useRestartSetup() {
  const act = useRpc(setOnboardingRpc); const cache = useQueryClient();
  return useMemo(() => async () => { const next = await act({ action: "restart" }); cache.setQueryData(onboardingKey, next); return next; }, [act, cache]);
}
