import { useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { GITHUB_SOURCE } from "../shared/brief-sources";
import { CompassReading, CompassRows, CompassWhen, NewCompassSource, compassChanged, compassKey, useCompassView } from "./compass-settings";
import { ConnectRows } from "./connect-tools";
import { FeatureSwitch, useFeature } from "./features";
import { openFold } from "./fold";
import { GithubSignIn } from "./github-signin";
import { useText } from "./i18n";
import { Button, type Theme } from "./kit";
import { EndpointRow, InputRows, InputsFoot, PlanRow, ReadTimeRow, SlackReadRows, WhenRows, briefChanged, briefSourcesKey, inputBad, listedInputs, slackInput, slackReadLine, useBriefSettings, useSourcesView } from "./morning-brief-settings";
import { SendToPaseoRow } from "./send-to-paseo";
import { MoreRow, OpenRow, RowsCard, SettingsSection, SubBody, SwitchRow } from "./settings-rows";
import { SlackSettings } from "./slack-settings";
import { openOverseerPanel, useStartSetup } from "./source-setup";
import { TelegramSettings } from "./telegram-settings";
import { WorksWellRows } from "./works-well";

const ANOTHER = "brief.another";
/** The reads that decide which rows stand under Connected (each query's second key). */
const FIRST_READS = new Set(["features", "github-signin", "slack-status", "telegram-status", "brief-sources", "compass"]);

/**
 * Settings → Connections (docs/settings.md#connections; the id is `brief`, Sources before 2.11): everything Follow-up is
 * connected to, as one list. Connected holds what works, each row with its own options inside; Add holds what isn't
 * there yet, and a row moves up once it works. Then what decides the developer's order, and the plugins that go with it.
 * Each row reads its own state, so sources off, or their read failing, never hides GitHub, Slack or Telegram; with
 * sources off nothing about them is read or drawn but the way to turn them on.
 */
export function ConnectionsCategory({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const c = theme.colors; const look = { theme, compact };
  const cache = useQueryClient();
  const feature = useFeature("compass"), on = feature.on;
  const settings = useBriefSettings(on).data, sources = useSourcesView(on), compass = useCompassView(on).data;
  const all = on ? sources.query.data?.sources ?? [] : [], slack = settings ? slackInput(all) : null, reviews = all.find(r => r.id === GITHUB_SOURCE);
  const rows = listedInputs(all).filter(r => r !== slack);
  const picked = on ? compass?.settings.sources.length ?? 0 : 0;
  const connected = () => { void cache.invalidateQueries({ queryKey: briefSourcesKey }); void cache.invalidateQueries({ queryKey: compassKey }); };
  // What reading Slack's messages adds to its row: the source's options, or the way to connect it.
  const reads = slack && settings ? { on: slack.on, line: slackReadLine(slack, tr), bad: inputBad(slack), rows: <SlackReadRows {...look} row={slack} view={settings} sources={sources} /> }
    : on ? { on: false, line: null, bad: false, rows: <ConnectRows {...look} only="slack" onConnected={connected} frame={x => <SubBody {...look}>{x}</SubBody>} /> } : null;
  // Until each has answered once, a list that looks empty may only be unread.
  const unread = useIsFetching({ predicate: q => q.state.status === "pending" && !q.state.errorUpdateCount && FIRST_READS.has(String(q.queryKey[1])) });
  const setup = useStartSetup(openOverseerPanel);
  const [adding, setAdding] = useState(false);
  // Asking for a source turns them on: it would be added and never read.
  const add = () => { if (!on) feature.set(true); setAdding(true); openFold(ANOTHER); };
  const first = !rows.length && !picked && !slack?.on;
  return <>
    <SettingsSection title={tr("settings.connections.connected")} info={tr("settings.hints.connections")} theme={theme} compact={compact}>
      <RowsCard theme={theme} none={unread ? null : tr("settings.connections.none")}>
        <GithubSignIn {...look} place="connected">
          {reviews && <SwitchRow {...look} fold="brief.github" label={tr("settings.connections.reviews")} hint={reviews.on && reviews.detail ? reviews.detail : tr("settings.connections.reviewsHint")}
            value={reviews.on} onChange={v => sources.change.mutate({ on: { [reviews.id]: v } })} />}
        </GithubSignIn>
        <SlackSettings {...look} place="connected" reads={reads} />
        <TelegramSettings {...look} place="connected" />
        {on && compass && <CompassRows {...look} view={compass} />}
        {on && settings && <InputRows {...look} rows={rows} view={settings} sources={sources} />}
        {on && <InputsFoot {...look} sources={sources} compass={compass} />}
      </RowsCard>
    </SettingsSection>
    <SettingsSection title={tr("settings.connections.add")} theme={theme} compact={compact}>
      <RowsCard theme={theme} testID="follow-up-connect-tools">
        <GithubSignIn {...look} place="add" />
        <SlackSettings {...look} place="add" reads={reads} />
        <TelegramSettings {...look} place="add" />
        {on && <ConnectRows {...look} onConnected={connected} listed={new Set(all.filter(r => r.kind !== "skipped" && r.server).map(r => r.server!))} frame={x => <SubBody {...look} plain>{x}</SubBody>} />}
        <OpenRow {...look} id={ANOTHER} title={tr("settings.connections.another")} line={tr(first ? "settings.connections.firstHint" : "settings.connections.anotherHint")} wide
          mark={<Icon name="Plus" size={15} color={c.foreground} />} controls={<>
            <Button {...look} kind="primary" title={tr("settings.connections.assistant")} loading={setup.starting} onPress={() => void setup.start()} />
            <Button {...look} title={tr("settings.connections.myself")} loading={feature.busy && !on} onPress={add} />
          </>}>
          {on && compass && adding && <NewCompassSource {...look} view={compass} onDone={() => setAdding(false)} />}
          {on && <ConnectRows {...look} only="other" onConnected={connected} frame={x => <SubBody {...look}>{x}</SubBody>} />}
          {on && <EndpointRow {...look} sources={sources} />}
        </OpenRow>
      </RowsCard>
    </SettingsSection>
    <SettingsSection title={tr("settings.connections.decides")} theme={theme} compact={compact}>
      <RowsCard theme={theme}>
        <FeatureSwitch id="compass" label={tr("settings.connections.rank")} look={{ ...look, lead: true }} />
        {on && settings && <>
          <PlanRow {...look} view={settings} />
          <ReadTimeRow {...look} view={settings} cadence={picked ? compass!.settings.cadence : null} />
          <MoreRow {...look} id="brief.more" title={tr("settings.connections.more")} changed={briefChanged(settings) + (compass ? compassChanged(compass.settings) : 0)}>
            <CompassReading {...look} />
            <CompassWhen {...look} part="cadence" />
            <CompassWhen {...look} part="routing" />
            <WhenRows {...look} view={settings} />
          </MoreRow>
        </>}
      </RowsCard>
    </SettingsSection>
    <SettingsSection title={tr("onboarding.worksWell.title")} theme={theme} compact={compact}>
      <RowsCard theme={theme}><SendToPaseoRow {...look} /><WorksWellRows {...look} /></RowsCard>
    </SettingsSection>
  </>;
}
