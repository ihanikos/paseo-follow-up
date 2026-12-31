import { answerReads } from "./server/joined-reads";
import { StoppedPrompts } from "./server/stopped-prompts";
import { endsOnStoppedPrompt } from "./shared/stopped-prompt";
import type { TurnEntry } from "./shared/turn-rows";
import { FullConversations } from "./server/full-conversations";
import { smartHandles, type RowEntry } from "./shared/full-conversation";
import { conversationFull, refusesNothing } from "./shared/full-words";
import { quotaResetsAt, quotaStop } from "./shared/quota-stop";
import { readSharedJson } from "./server/shared-file";
import { machineCostOf, ownWindow, usageStats, type MeterWindow, type UsagePeriod, type UsageStats } from "./shared/usage-stats";
import { FOLDED_CONTEXT_NOTE, foldedLinksNote, standingCardNote } from "./shared/one-ask";
import { EXPLAINS_NOTE, explains } from "./shared/ask-text";
import { picturesAsCards, type AskLink } from "./server/ask-pictures";
import { labelQueue, needsCheck, NO_QUEUE, prQueueState, requeue, resolveQueue, statusOnly, type RepoQueue } from "./shared/merge-queue";
import { mergeUsageStats, seenParts, type UsageHostInput, type UsageSeen } from "./shared/usage-fleet";
import { githubUsage, ingestCommands, withGithub } from "./server/github-usage";
import { jobRuns } from "./server/job-runs";
import { agentsUsed, DayHolds, DayHoldStore } from "./server/day-hold";
import { activityTone, followUpActivity, type JobId } from "./shared/activity-page";
import { autoTurnsPerHour } from "./shared/send-decision";
import { meters as usageMeters } from "./shared/usage";
import { writeFileAtomic } from "./server/atomic-write";
import { pathToFileURL } from "node:url";
import { newestActivity } from "./shared/home-arrange";
import { notStarted, plainError } from "./shared/errors";
import { TranscriptTitleLookup, TranscriptTitleStore, trackedTitleTranscripts } from "./server/transcript-titles";
import { fillLinkedTitles, fillWorkspaceTitles, localTitles, workspaceNeedsTitles, type TitleIndex } from "./shared/local-titles";
import { settleWithin, stopWorker } from "./server/teardown";
import { Alerts } from "./server/alerts";
import { AgentApprovals } from "./server/approvals";
import { askSays, hideStillNeeded, quietTasks, stillNeededDays, stillNeededList, stillNeededRow, stillNeededValues } from "./shared/still-needed";
import { namesParts, rpcBridge as makeRpcBridge } from "./server/rpc-bridge";
import { realpathNearest } from "./server/write-through";
import { pluginCaller } from "./server/call-plugin/index";
import { EngineLink, engineSocketPath, relayDictation } from "./server/dictation-engine";
import { ALERT_TTL, parseAlertId } from "./shared/alerts";
import { awaitLock, WriteHealth } from "./server/write-behind";
import { actorBy, actorOf, ledgerBy, DEVELOPER, FOLLOW_UP, type Actor } from "./shared/actor";
import { TICK_MS } from "./shared/poll";
import { PluginMove } from "./server/plugin-move";
import { recordDrop } from "./server/client-drops";
import { TelegramChannel } from "./server/telegram";
import type { OutPicture } from "./server/telegram-pictures";
import { isUnproven, type ChannelAuthor, type ChannelTarget } from "./shared/channel";
import { searchRows } from "./shared/search";
import { moveData, dataDirs, writeLegacyHeartbeat, type DataMove } from "./server/data-move";
import { lastingApi, type LastingApi } from "./server/lasting-api";
import { pluginCall, pluginCallRpc } from "./server/plugin-call";
import { isRecovery, withRuntimePrelude, invokeSelf, PLUGIN_ID } from "./shared/legacy";
import { displayPreferences, followUpRowMigration, keepInstallDefaults, rankerEnabled, trustBypassEnabled } from "./shared/display";
import { TASK_DONE, closeAsk, deferredNow, DEFAULT_QUESTION_MODE, QUESTION_DEDUPE_MIGRATION, anyAnsweredInChat, dropUnsentAnswers, collapseDuplicateQuestions, questionPreferences, isOpen as questionOpen, type Question, type QuestionMode } from "./shared/questions";
import { cardDecisions, CardActs, CardWorkers } from "./server/card-runner";
import { isStepCard, ON_A_CARD, type CardWorld } from "./server/card-acts";
import { AskedStarts } from "./server/open-requests";
import { HeldPlans, arrival, leaving, withoutPlans } from "./server/held-plans";
import { answerRecipients, askQuestion, coverNote, explainsNote, mergedDecisionsNote, stillOpenNote, needsYouLinks, needsYouQuestions, recordAnswer, settleAsks, syncTaskQuestions, turnQuestionsRecord, undoDismiss, withdrawQuestion } from "./server/questions";
import { dismissItem, dismissedNeeds, undoDismissItem } from "./server/dismiss";
import { developerSetSpec } from "./server/spec";
import { Cards, CardsStore, cardMedia } from "./server/cards";
import { ASSISTANT_CARDS, assistantBlockRefusal, cardContents, cardSummary, freshness, type AgentNow } from "./shared/cards";
import type { PluginServerContext, PluginHandlerContext, PluginHookContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { PluginRpcContract, PluginSubscriptionContract } from "@getpaseo/plugin";
import { FEED_PACE_MS, HomeFeed, ValueFeed, WorkspacesFeed } from "./server/feeds";
import { subscription, type Cleanup } from "./server/subscription";
import { ASKED_ARCHIVED, ContextRequests, contextRecipient, noteRecipient, questionRecipient } from "./server/context-requests";
import { agentQuestionPrompt, noteQuestionNext, questionHistory, questionsByWorkspace, questionTask } from "./shared/your-questions";
import { agentContextPrompt, contextFor, deckCards, needsSource, sentOnCard, type ContextVia } from "./shared/catch-up";
import { buildHome, followUpLog, lastWorkdayEnd, raisedLeads, type Workstream } from "./shared/home";
import { arrangeHome, needsNow, parseHomeView } from "./shared/home-arrange";
import { filterOf } from "./shared/filters";
import { workspaceNow } from "./shared/now";
import { assistantAlerts, liveNeedItems, needsYou, queueFixing } from "./shared/attention";
import { homeReplies, issueRef, repliedAt, replyKey } from "./shared/item-reply";
import { replyReader, sendReply, type ItemReplyDeps } from "./server/item-reply";
import { stableMessageId } from "./server/delivery";
import { alertId, type Alert, type StillNeededAsk } from "./shared/alerts";
import type { SortMode } from "./shared/sort";
import type { ZodType, output as zOutput } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import { agentRunning, DISMISSED_ASK_NOTE, sameAsk } from "./shared/inbox";
import { DeviceZoneStore } from "./server/device-zone";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { homedir, hostname } from "node:os";
import { activityPage, agentView, boundHistory } from "./shared/history";
import * as rpc from "./shared/contracts";
import { slackHandoverRpc, slackInRpc, SLACK_PLUGIN } from "./shared/slack-line";
import { agentOpenWork, agentOpenWorkRpc, turnsGoOut } from "./shared/agent-open-work";
import { LogRing } from "./server/report-issue/diagnostics";
import { followUpReporter, reportAgents } from "./server/report-issue-adapter";
import { reportDestinationView, reportTarget } from "./server/report-local";
import { githubApi, hasKeyring, setAddedAccounts } from "./server/github-api";
import { githubSetup } from "./server/github-setup";
import { GithubSignIn } from "./server/github-signin";
import { GithubAccounts } from "./server/github-accounts";
import { GithubOffError, githubOffText } from "./shared/github-setup";
import { browserRepositories, browserWorkspaces, prClaims, prOwner } from "./server/pr-owner";
import { bundleCounts, exportBundle, importLinks, importWorkspace, markMoved, parseBundle } from "./shared/workspace-transfer";
import { ASSISTANT_KEY, assistantAsks, holderOf, questionHolders, type State, type Workspace } from "./shared/model";
import { hotNote, hotWhere, lanesOf, shortTitle } from "./shared/coordination";
import { createdItems } from "./server/created-items";
import { missingPrError, registerPr } from "./server/register-pr";
import { TurnLoad } from "./server/turn-load";
import { HowTo } from "./server/how-to";
import { handoffsWaiting } from "./shared/coordination";
import { loadLine } from "./shared/agent-text.mjs";
import { isWorkspaceRoot, type WorkspaceAgent } from "./server/workspace-agent";
import { BackgroundAgents, backgroundAgentsFile } from "./server/background-agents";
import { HelperWorkspaces } from "./server/helper-workspaces";
import { mayEnroll, recordedRecoveryAgent } from "./server/tasks";
import { Store, agentWrite, developerWrite } from "./server/store";
import { PriorityStore } from "./server/priorities";
import { freshPriorities } from "./shared/priorities";
import { UsageReader } from "./server/usage";
import { quotaHintOf } from "./shared/quota-stop";
import { Engine, FOLLOW_TURNED_OFF, agentWorkspace, findWorkspace } from "./server/engine";
import { applyFollowChoices } from "./server/follow-choices";
import { turnStarted, turnEnded, agentTrackedWorkspace, settleFromChat, settlePicks } from "./server/turn-events";
import { onHandedTask } from "./server/submissions";
import { PrOpeners } from "./server/pr-openers";
import { TurnTimeline } from "./server/turn-timeline";
import { nextMessageInfo } from "./shared/task-rows";
import { sendingOf } from "./shared/sending";
import { Github } from "./server/github";
import { PrStats } from "./server/pr-stats";
import { FleetStore } from "./server/fleet";
import { HostsSeenStore } from "./server/hosts-seen";
import { SettingsSync, agentsAdapter, dispatchAdapter, documentAdapter, followAdapter, mapStoreAdapter, updatesAdapter, KnownProjects } from "./server/settings-sync";
import { SCALE } from "./shared/scale";
import { ASSISTANT_FLEET_CONTRACT, assistantHereLine } from "./shared/assistant-host";
import { pendingRepair, repairOf } from "./server/pr-send-fix";
import { sendItems } from "./shared/send-words";
import { ReviewerConfigStore, ReviewerSuggestions, lastAskedFromHistory } from "./server/reviewer-config";
import { askedFor, lastAsked, mergeAsked, repoKey } from "./shared/reviewers";
import { Graphite } from "./server/graphite";
import { BrowserBridge } from "./server/browser-bridge";
import { PrActions } from "./server/pr-actions";
import { StartWorkspace, developerTurns } from "./server/start-workspace";
import { AgentRecords } from "./server/agent-records";
import { chatTail } from "./server/chat-tail";
import { AgentActions, AGENT_TOOLS, controlAndSend, type AgentActionDeps, type AgentTool } from "./server/agent-actions";
import { SendToPaseoSetup, installSource, serverIdFrom, CACHE_MS as SEND_CACHE_MS } from "./server/send-to-paseo";
import { WorksWell, CACHE_MS as WORKS_CACHE_MS } from "./server/works-well";
import { ListedPlugin } from "./server/listed-plugin";
import { PluginList, type DaemonPluginRow } from "./server/plugin-list";
import { Forgejo, forgejoInstalled, FORGEJO_DETAIL_RPC, FORGEJO_PLUGIN_ID, FORGEJO_TIMEOUT_MS } from "./server/forgejo";
import type { PluginRow } from "./shared/send-to-paseo";
import { PaseoGateway, checkoutRepo, paseoHome, clientEntry, daemonOptions, closeConnections, sessionGuardHolds, sessionGuardOwnsInterruption, compactionJustDelivered } from "./server/daemon";
import { mcpSource } from "./server/mcp-source";
import * as agentText from "./shared/agent-text.mjs";
import { excludeStack } from "./server/exclusions";
import { applyDiscovery, mainWorkDue, markMainWork } from "./server/discovery";
import { lifecycleWrite, recoveryBatch } from "./shared/follow-up";
import { Deployments } from "./server/deployments";
import { DeployHealth, DeployHealthStore } from "./server/deploy-health";
import { DEPLOY_CHECK_KEY, deployWaits } from "./shared/deploy-wait";
import { AgentHooks, guardOff } from "./server/agent-hooks";
import { PrGuardSocket } from "./server/pr-guard-socket";
import { PrShellGuard, ShellFacts, takesSteps } from "./server/pr-shell-guard";
import { StepPermissions } from "./server/step-permissions";
import { LostCards } from "./server/step-cards-together";
import { CodexHooks } from "./server/codex-hooks";
import { NO_SESSION, withSessionMcp } from "./server/session-mcp";
import { attachableTools, nativeTools, nativeToolsAvailable, PREFIX, toolDelivery, type Invoke, type Live, type SessionFlags } from "./server/native-tools";
import { nativeRecord, openedWithOldNames, openFlags, sessionToolsPath, sessionToolsRecord, sweepSessionFiles } from "./server/session-tools";
import { restartNoticeFor, sessionToolsFor, toolsUnproven, type SessionToolsRecord } from "./shared/turn-checks.mjs";
import { compact, teach } from "./server/mcp.mjs";
import { listsTasks } from "./shared/task-dup";
import { cardHeld, openAskOf, pointsRefusal } from "./shared/points-at";
import { Wait, waitStatus, type WaitPaseoConfig } from "./server/wait";
import { removeGlobalRegistrations } from "./server/mcp-registrations";
import { TrustBypass } from "./server/trust-bypass";
import { scopes } from "./server/scopes";
import { TASK_LINK_KEY, auditTask, briefTask, firstPrompt, linkPossible, linkTask, linkedUpdate, openLink, ownerChain, ownsOpenTask, prRefusal, registerTasks, writerRefusal, writerTask, type ChainLookup, type TaskRef, type WriteVia } from "./shared/task-links";
import { resolveTask } from "./shared/task-dup";
import { TaskLinker } from "./server/task-links";
import { EndedJobs } from "./server/task-movers";
import { StopClock } from "./server/stop-clock";
import { TaskUpdates } from "./server/task-updates";
import { WaitWakes } from "./server/wait-wakes";
import { PrReleases } from "./server/pr-releases";
import { clearHeard, noteUpdate, taskWords, type UpdateMode } from "./shared/task-updates";
import type { NothingMovingEntry } from "./shared/task-nudges";
import { movingPage, movingView } from "./shared/task-movers";
import { namedWake } from "./shared/parked";
import { taskStatus } from "./shared/task-status";
import { TurnEnd, isTurnEndItem, turnEndDelivery, turnEndItemId } from "./server/turn-end";
import { RepliedOpen, stillOpenAfterReply } from "./server/replied-open";
import { turnIdOf, ourSendCanceled } from "./shared/status";
import { answerStillNeeded, reopenTask, updateObligation, waiveTask } from "./server/obligations";
import { LandedCloses, releaseReader } from "./server/landed-closes";
import { mineOf, readFailedEmpty, type PrInboxView } from "./shared/pr-inbox";
import { requireAnswerNotHeard, TheirWord } from "./server/their-word-gate";
import { BY_AGENT } from "./shared/activity";
import { PrAnswers } from "./server/pr-answers";
import { agentsAbove, gainLines, gains, gainsSaid, LOOSENS, noteStopped, SHELL_STEP, startAllows, StepGate, stepPlan, type StepArgs, type StepContext } from "./server/pr-steps-gate";
import { askPrReader, OutdatedAsks } from "./server/outdated-asks";
import { FinishGitReader, restoreMcpConfig, writeFinishGit } from "./server/finish-git";
import { agentsNow, stopAndCheck, type UndoClient } from "./server/started-undo";
import { foldersOf, knowsFolder } from "./server/proven-folder";
import { archiveFinished, type ArchiveResult } from "./server/finish-archive";
import { archiveAllConfirm, archiveResultLine, finished, FINISHED_WORD } from "./shared/finish";
import { closable, closedLines } from "./shared/landed-closes";
import { Inbox, INBOX_WRITE_MS, type GuardPause } from "./server/inbox";
import { BriefTimeline } from "./server/brief-timeline";
import { DailyMessages, DailyMessageStore, DayTimeline, type MessageGround } from "./server/daily-message";
import { ASK_CANDIDATES_MAX, DAY_CARD_KIND, DAY_CARD_VERSION, askReplySchema, chatLabel, daySignal, liveDay, sourceErrorLine, withNeeds } from "./shared/daily-message";
import { sinceBlock } from "./shared/brief-since";
import { keyOfRef, zoned } from "./shared/linear-queue";
import { daemonDirectory, guardPath } from "./server/inbox-directory";
import { compactionOnly, fileSources, type Sources } from "./server/inbox-classifier";
import { readInTurn, tookUp } from "./server/turn-answer";
import { voucher } from "./server/sent-records";
import { daemonReopenGap, onBeforeSend, onDaemonConnect, onDaemonReconnect, openConnection, REOPEN_GAP_MS, sharedConnect, type OpeningAgent } from "./server/daemon";
import { MissedOpens } from "./server/missed-opens";
import { MessageQueue, undeliveredEntry } from "./server/message-queue";
import { GONE_REASON, leftAt, queueView } from "./shared/queue";
import { copyFile, readFile, rename, stat } from "node:fs/promises";
import { HistoryCache } from "./server/history-cache";
import { Governor } from "./server/governor";
import { ListCache } from "./server/list-cache";
import { firstRunStamp, scopeWriter, workflowSummary } from "./server/scopes";
import { turnPrint } from "./server/outside-runs/turn-print";
import { maintainTasks, type NudgeReceipt } from "./shared/task-due";
import { PrWorkflowStore } from "./server/pr-workflow";
import { LabelQueues } from "./server/label-queues";
import { QueueNext } from "./server/queue-next";
import { QueueReads } from "./server/queue-reads";
import { anyNoReview, commandName, handsMergeBack, mayLabel, reviewRules } from "./shared/pr-workflow";
import { saveWorkflow, workflowWords } from "./server/workflow-words";
import { replyChoice, stepAllowed } from "./shared/pr-steps";
import { configReviewRules, emptyPrWorkflowConfig, mergeMethodFor, noReviewRepos, workflowFor, type SetPrWorkflowInput } from "./shared/workflows";
import { gitProjectRepo } from "./server/daemon";
import { gitlabHosts, glabSetupStatus } from "./server/gitlab-hosts";
import { batchArchive, pruneUnsent } from "./server/batch-archive";
import { statusCheck } from "./server/status-check";
import { NO_USAGE, type Usage } from "./shared/usage";
import { conversationGone, isLoaded, activeWindowMs, DEFAULT_ACTIVE_WINDOW_DAYS, markInUse, ownTurn, OWN_USE_CALLS, sentTurn, USE_MARK_MS } from "./server/agent-load";
import { DEFAULT_MAX_AUTO_SENDS } from "./shared/send-decision";
import { ACTIVE_SCOPE_MIGRATION, PRUNE_MIGRATION, turnAutoSendOn, autoSendsByDefault, FOLLOW_EVERY_MIGRATION, followsByDefault, followsEvery, migrateFollowEvery, optedOut } from "./shared/settings";
import { Overseer, OVERSEER_TOOLS, type OverseerPaseo, type OverseerTool, providerModel } from "./server/overseer";
import { OVERSEER_LABEL } from "./shared/overseer";
import { askWorkspaceRefusal, assistantCaller, assistantHolder } from "./server/assistant-caller";
import { mayAct } from "./server/may-act";
import { withDaemon } from "./server/daemon";
import { AgentCommands, CommandsStore } from "./server/agent-commands";
import { RenameService, RenameStore, renameDaemon } from "./server/rename";
import { DispatchService, DispatchStore, handedInput, type ActionChange, paseoAway, type DispatchPaseo, type DispatchProject } from "./server/dispatch";
import { LinearIssues } from "./server/linear-issues";
import { LinearQueue, LinearQueueStore } from "./server/linear-queue";
import { HANDOFF_ACTION, learnedTeams, linkRef, teamOrgs } from "./shared/dispatch";
import { Handoffs } from "./server/handoffs";
import { agentLink, workspaceLink } from "./shared/handoff";
import type { ChannelId } from "./shared/channel-id";
import type { Went } from "./server/telegram-decisions";
import type { BundleRoute, DecisionRow } from "./server/decision-bundle";
import { TurnsSeen } from "./server/turns-seen";
import { holderOf as issueHolderOf, issueWorkspaces, sourceHolder } from "./shared/issue-workspace";
import { accountHold, jobAccount } from "./server/account-room";
import { currentSummary } from "./shared/about";
import { RpcTiming } from "./server/rpc-timing";
import { hostAtLeast, hostFeature, hostVersionAtLeast, ROW_BADGES_SINCE, STORED_CHATS_SINCE, TOOLS_REATTACH_SINCE, type ServerInfo } from "./server/host-features";
import { ToolsInstance } from "./server/tools-instance";
import { WorkspaceStatePublisher } from "./server/workspace-state";
import { workspaceStates as statesOf, WORKSPACE_STATE_KEY } from "./shared/workspace-state";
import { PromptOffers, watchLaunches } from "./server/prompt-offers";
import { CHANGED_INSTRUCTIONS_HEADER, CODEX_PROMPT_MIN, FIRST_INSTRUCTIONS_HEADER, atLeast, changedInstructions, codexVersion, promptRecordPath, withSystemPrompt, type BridgeTexts, type PromptDeps, type PromptRecord } from "./server/session-prompt";
import { configuredAutoAccept, launchConfig, picksOwnMode, type HelperLaunch } from "./shared/launch-mode";
import { baseProvider, blockedTools, isAcp, openCapabilities, providerCaps, providerKinds, providerNotes, setProviderKinds } from "./shared/provider-support";
import { SessionCapabilities, withoutCapabilities } from "./server/session-capabilities";
import { noteOpen } from "./server/tools-off-open";
import { ToolsOffCards } from "./server/tools-off-cards";
import { TOOLS_OFF_KIND, TOOLS_OFF_VERSION, turnOnTargets } from "./shared/tools-off";
import { turnOnTools, TurnOnRuns } from "./server/tools-turn-on";
import { ReportWorkspaces, reportPlace } from "./server/report-send";
type ServerInfoClient = { getLastServerInfoMessage?: () => ServerInfo };
import { inboxAnswer } from "./server/etag";
import { CheckWatches } from "./server/check-watches";
import { TerminalOutput } from "./server/terminal-output";
import { TerminalRuns, type TerminalRun } from "./server/terminal-runs";
import { TERMINAL_COLOURS, TerminalScreens } from "./server/terminal-screens";
import { failedMessage, lostMessage, stillMessage, stoppedMessage, workedNote, SECRET_WORD, type CommandEnd, type CommandRun } from "./shared/terminal-run";
import { commandError, shortFolder } from "./shared/terminal-command";
import { isSignIn } from "./shared/terminal-screen";
import { risksOf } from "./shared/hard-to-undo";
import { ScheduledTasks } from "./server/scheduled-tasks";
import { githubOffChecksAnswer, waitForChecksAnswer } from "./server/wait-for-checks";
import { tellMeWhenAnswer } from "./server/tell-me-when";
import { OutsideReads } from "./server/tell-outside";
import { ArchiveReview } from "./server/archive-review";
import { chatFile } from "./server/archive-review-digest";
import { REVIEW_KEY, REVIEW_SOURCE, isArchiveReview, reviewTitle } from "./shared/archive-review";
import { keepsFolder } from "./shared/archive-verdicts";
import { jobAgentRunner, type JobPaseo } from "./server/job-agent";
import { AiJobs } from "./server/ai-jobs";
import { USAGE_FILE, readUsage } from "./server/usage-record";
import { HOUR_MS } from "./shared/usage-record";
import { runningCost, turnCause, turnRow } from "./server/turn-usage";
import { liveRankSources, Ranker, RANKER_ROLE_DEFAULT } from "./server/ranker";
import { MorningBrief, MorningBriefStore, mcpproxyChat } from "./server/morning-brief";
import { matchPlan } from "./shared/morning-brief";
import { askSource } from "./server/ask";
import { BriefSources } from "./server/brief-sources";
import { Compass, CompassStore } from "./server/compass";
import { FeatureSwitches } from "./server/features";
import { GITHUB_SOURCE, type SourcesChange } from "./shared/brief-sources";
import { briefReads } from "./shared/source-display";
import { featureOffMessage } from "./shared/features.mjs";
import { heardWords, nobodyNeeds } from "./shared/nobody";
import { COMPASS } from "./shared/compass";
import { liveRun, NoSourceError, SourceOffError, sourceDirectory } from "./server/source-tools";
import { AgentReader, SourceToolsStore } from "./server/source-hosts";
import { HttpMcpHost } from "./server/http-mcp";
import { anySourceOn, SourceSetup, SourceSetupStore } from "./server/source-setup";
import { connectedNote } from "./shared/connected-note";
import { countedAlerts, INVITE_KEY, SOURCES_OFF_KEY } from "./shared/source-setup";
import { toolName } from "./shared/connect-tools";
import { ConnectTools } from "./server/connect-tools";
import { McpProxy } from "./server/mcp-proxy";
import { EndpointKeys } from "./server/endpoint-key";
import { SecretRequests, withSecretWrites } from "./server/secret-requests";
import { SECRET_SOURCE, secretLifetimeOf, secretRequestIdOf } from "./shared/secret-requests";
import { SecretGuard, createSecretStore } from "./server/secret-core/index";
import { markExpired } from "./server/secret-gives";
import { AboutService, AboutStore, agentsMeta, confirmTogether, liveSources, summaryHistory, type AboutContext } from "./server/about";
import { LinkedService, LinkedStore, liveLinkedSources, type LinkResult } from "./server/linked";
import { workspaceRefs } from "./shared/linked-extract";
import { knownTeams } from "./shared/linked";
import { projectLabel } from "./shared/project-label";
import { wholeServer } from "./server/whole-paseo";
import { hasTranscript, readTranscript, transcriptTurn } from "./server/transcript";
import { lineReader } from "./server/agent-tree-lines";
import { OutsideRuns } from "./server/outside-runs";
import { AgentSettingsStore, enabledHarnesses, ProviderCatalog, type CatalogSource } from "./server/agent-settings";
import { labelsFor, providerName, resolveRole, roleSummary, type AgentSettingsView } from "./shared/agent-settings";
import { OnboardingStore, ReadinessChecks, ghLogin, nativeAgentCount } from "./server/onboarding";
import { oneChangePerWorkspace, type GhResult } from "./shared/onboarding";
import { execFile, spawn } from "node:child_process";
import { compactHeap, watchMemory, writeHeartbeat } from "./server/memory";
import { UpdatesStore } from "./server/updates";
import { Updater } from "./server/updater";
import { dropCatalogHome, followCatalog, finishSwitch, readCatalogHome } from "./server/catalog-home";
import { RegistryChecker, registryUrl, type RegistrySnapshot } from "./server/update-registry";
import { checkProvenance, tarballChangelog } from "./server/update-provenance";
import { watchdogSource } from "./server/update-watchdog-source";
import { busyAgents, type Busy } from "./shared/update-policy";
import { VersionsStore, demoOverride, describeSelf, readPackage, type SelfInstall } from "./server/release-notes";
import { updatesViewSchema, type UpdatesView } from "./shared/updates";
import { PLUGIN_NAME, releaseNotesViewSchema, versionsOnly, type ReleaseNote, type ReleaseNotesView } from "./shared/changelog";
import { BRIEF_KIND, BRIEF_VERSION, cardHoldsRow, closedByFollowUp, prState, prStates, validateNeedsYou, type NeedsYouRecord } from "./shared/brief";
import { POINTER_FOLD_MIGRATION, foldedAsk } from "./shared/needs-block";
import { cardItemKeys } from "./shared/card-items";
import { allAgents, followedRow } from "./server/directory";
import { ARCHIVED_NEEDS_YOU_NOTE, paseoShowsLive } from "./shared/reopen";
import { ImageStore, lineImageIds, readAttachmentImage } from "./server/image-store";
import type { ImageRef, ImageUpload } from "./shared/images";
import { imageSupport, trustHarnessImageProviders } from "./server/image-support";
import { TRIAGE_DEFAULTS, triageSettingsOf } from "./shared/issue-triage";
import { findPr, forgeOf, gitlabParts, mergedKey, prOfUrl, repoOfKey, prKeyOf, refOf, samePrKey, parsePrKey } from "./shared/forge";
import { ALREADY_MERGED, alreadyMergedText } from "./shared/merge-click";

/** Why the queue lets a message go whose agent was archived meanwhile. */
/** A Refresh of everything while background work is held (invariant 106): the first pass after the hold reads it all. */
const REFRESH_WAITS = "Not refreshed yet: this computer is busy, so Follow-up waits with reading every workspace, and does it by itself once that ends. With a workspaceId, that workspace's PRs are read now.";
const AGENT_ARCHIVED = "The agent was archived, so the message wasn't sent.";
/** Agent calls that only the main agent makes: one of these from a successor means the handover is in use. */
const MAIN_WORK = new Set(["follow.sync", "follow.register-pr", "follow.obligation", "follow.done", "follow.acknowledge", "follow.exclude-stack", "follow.ask-question", "follow.record-answer", "follow.withdraw-question", "follow.needs-you"]);

/** RPCs that may change a setting (invariant 481): the settings sync stamps right after one succeeds. */
const SETTINGS_TOUCH = /^follow\.(set-|save-reviewers$|agent-act$|overseer-act$|run-action$)/;

export default function contribute(host: PluginServerContext) {
  // Every handler's `paseo` sees workspaces with no project too (server/whole-paseo.ts, a-workspace-needs-no-project).
  const server = wholeServer(host);
  // Report an issue's "recent warnings and errors": this worker's own [follow-up] console lines, in memory only.
  const startedAt = Date.now();
  const logRing = new LogRing();
  const restoreConsole = logRing.capture("[follow-up]");
  let toolTransport = "stdio bridge, or no session opened yet";
  const displaySettings = server.registerSettings(displayPreferences);
  const questionSettings = server.registerSettings(questionPreferences);
  // An unreadable setting means the default, which never lets an agent build ahead of the developer.
  const questionMode = async (): Promise<QuestionMode> => { try { const state = await questionSettings.read(); return state.status === "ready" ? state.values.mode : DEFAULT_QUESTION_MODE; } catch { return DEFAULT_QUESTION_MODE; } };
  // 2.0's one-time move from 1.x's data directory; synchronous, before anything below writes to the new one.
  let dataMove: DataMove | null = null;
  try { dataMove = moveData(paseoHome); if (dataMove.status === "moved") console.warn(`[follow-up] moved data from ${dataMove.from} to ${dataMove.to}`); }
  catch (error) { console.error("[follow-up] couldn't move 1.x's data; starting on whatever the new directory holds", error); }
  const directory = dataDirs(paseoHome).directory;
  awaitLock(directory); // before the first store is made: the previous worker may still be saving, and `ready` takes the lock
  const deviceZone = new DeviceZoneStore(directory);
  // Resolved, as the agent hook names it (its own import.meta.url): the workspace text in the system prompt and the
  // hook's must be the same words, or every session start says it all again under a symlinked Paseo home.
  const bridge = realpathNearest(join(directory, "mcp.mjs"));
  // Which worker's native tools a session has, for the agent hook. Its file is written once this worker holds
  // the lock, which every session it opens waits for (`ready`).
  const toolsInstance = new ToolsInstance(directory);
  // Invariant 439: the GitHub request counts live beside the rest of the data (read by `ready`, with the lock held); agents' gh commands come in from the
  // provider hook's file every 10 minutes (and on each read), so the file stays small.
  const ghCommandsTimer = setInterval(() => void ingestCommands(join(directory, "hook-state"), githubUsage()).catch(() => 0), 10 * 60_000); ghCommandsTimer.unref?.();
  // Every RPC handler, also callable in-process: native agent tools run the same handlers the stdio bridge reaches.
  const handlers = new Map<string, { input: { parseAsync(value: unknown): Promise<unknown> }; run: (input: any, context: Omit<PluginHandlerContext, "paseo"> & { paseo: LastingApi }) => unknown }>();
  // Slow RPCs name themselves in the plugin's output, with the event loop's delay (server/rpc-timing.ts).
  const rpcTiming = new RpcTiming(); rpcTiming.start();
  // RPCs only (0.16 overloads `server.handle` for subscriptions too): a subscription goes straight to `server.handle`
  // through `serveFeed`, never into `handlers`, so the in-process path can't call one with an RPC context.
  // Set once the settings sync exists (below); the RPCs that can change a setting call it after they succeed.
  let settingsTouched = () => {};
  // Every handler's `paseo`, and what runs outside them: never the client Paseo made for one call, which it closes at
  // the reply or after 30 s (an-rpc-s-client-ends-with-it, server/lasting-api.ts).
  const api = lastingApi();
  type RpcContext = Omit<PluginHandlerContext, "paseo"> & { paseo: LastingApi };
  const handle = <I extends ZodType, O extends ZodType>(contract: PluginRpcContract<I, O>, handler: (input: zOutput<I>, context: RpcContext) => unknown) => {
    // Main-agent work by a successor makes its handover stick (see handBackMainAgent): noted after the call succeeds.
    // The main agent's own Follow-up calls count as use (a-working-agent-is-in-use), outside a repair's turn.
    const work = MAIN_WORK.has(contract.name), use = OWN_USE_CALLS.has(contract.name);
    // your-settings-are-the-same-on-every-host (invariant 481): a call that may change a setting stamps it at once.
    const touches = SETTINGS_TOUCH.test(contract.name);
    const run = work || use || touches ? (async (input: { agentId?: string }, context: RpcContext) => {
      const out = await (handler as (i: unknown, c: RpcContext) => unknown)(input, context);
      if (touches) settingsTouched();
      if (input?.agentId && work) await noteMainWork(input.agentId).catch(() => undefined);
      if (input?.agentId && use) await noteInUse(input.agentId, { call: true, repairTurn: repairTurns.has(input.agentId) }).catch(() => undefined);
      return out;
    }) as typeof handler : handler;
    // A schema error inside a handler (an internal cap, a stored record that no longer fits) reaches the caller as one
    // plain sentence, its issues logged; never as the validator's JSON (invariant pr-scale-lists-batch-not-throw).
    // The app and an agent get a card without what it holds (a-card-is-sent-as-it-can-be-pressed).
    const plain = async (input: unknown, context: RpcContext) => { try { return leaving(await (run as (i: unknown, c: RpcContext) => unknown)(input, context)); } catch (error) { throw plainError(error); } };
    // Invariant 439: a client RPC is the developer's click, one with an agentId (the stdio bridge) an agent's tool;
    // GitHub's budget serves clicks first, then agents, then Follow-up's own background reads.
    // a-developer-write-never-waits-on-a-tick, an-agent-write-never-waits-on-a-tick: neither's store writes are held
    // by a running tick (the lanes in server/store.ts).
    const asked = (input: unknown, context: RpcContext) => (input as { agentId?: unknown } | null)?.agentId
      ? agentWrite(() => withGithub({ priority: "agent" }, () => plain(input, context)))
      : developerWrite(() => withGithub({ priority: "click" }, () => plain(input, context)));
    handlers.set(contract.name, { input: contract.input, run: plain as never }); server.handle(contract, rpcTiming.timed(contract.name, (input: unknown, context: PluginHandlerContext) => asked(input, { ...context, paseo: api })) as never);
  };
  // What each subscription feed is made of may have changed (wired to the feeds below, server/feeds.ts). Cheap: a feed
  // with no subscriber does nothing, and an unchanged value pushes nothing.
  const feeds = { workspaces: () => {}, inbox: () => {}, home: () => {}, readsNow: () => {} };
  const noteMainWork = async (agentId: string) => {
    // A cheap check on the snapshot first: almost every call has no open handover, so nothing is written.
    if (!(await store.snapshot()).workspaces.some(w => mainWorkDue(w, agentId, Date.now()))) return;
    await store.mutate(state => { markMainWork(state, agentId); });
  };
  // a-working-agent-is-in-use: agents whose current turn is Follow-up's (a repair, a recovery or a turn-end check went
  // out to them alone), cleared when the turn ends. Their calls in that turn are Follow-up's, never their own use.
  const repairTurns = new Set<string>();
  const noteInUse = async (agentId: string, opts: { call?: boolean; repairTurn?: boolean } = {}) => {
    const now = Date.now();
    // A cheap check on the snapshot first: a mark is hourly at most, so almost every call writes nothing.
    if (!(await store.snapshot()).workspaces.some(w => w.mainAgentId === agentId && !(w.mainUseAt && now - Date.parse(w.mainUseAt) < USE_MARK_MS))) return;
    await store.mutate(state => { markInUse(state, agentId, now, opts); });
  };
  const store = new Store(directory, 1_000);
  store.awaitLock(); // the previous worker may still be saving: `ready` takes the lock
  store.normalize = settleAsks;
  const onboarding = new OnboardingStore(directory);
  // PR workflow (Graphite or plain GitHub) per repository; scopes.json carries each agent's so its instructions match.
  const prWorkflow = new PrWorkflowStore(directory);
  let workspaceRepos: Map<string, string> = new Map();
  const workspaceRepo = (w: Workspace): string | null => (w.prs.find(p => p.snapshot?.state === "OPEN") ?? w.prs.at(-1))?.repo ?? workspaceRepos.get(w.id) ?? null;
  /** Every repository a workspace touches: its open PRs' and its checkout's (the agent text's No review is all-or-nothing). */
  const touchedRepos = (w: Workspace): string[] => [...new Set([...w.prs.filter(p => p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED").map(p => repoKey(p.repo)), ...(workspaceRepo(w) ? [repoKey(workspaceRepo(w)!)] : [])])];
  const knownRepos = (state: { workspaces: Workspace[] }) => new Set([...state.workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => w.prs.map(p => repoKey(p.repo))), ...[...workspaceRepos.values()].map(repoKey)]);
  /** Hand-offs link their task (shared/task-links.ts), as last read; unknown is on (invariant 7). */
  let taskLinksOn = true;
  // One list of tasks nothing moves (a-nudge-checks-the-leaf-first): null keeps a workspace's quiet hand-offs in its due
  // list as before (the switch off, or What moves a task off for it); else the main agent's list from the last pass.
  let taskNudgesOn = true;
  let dispositionsOn = true;
  // Its dry run (on by default): scopes.json says "dry-run" and the hook logs the line instead of saying it.
  let dispositionsDry = true;
  // the-task-is-the-report: on and out of its dry run, the main agent hears task updates and the count of 876.2 is off.
  let updatesOn = true;
  let updatesDry = true;
  const updateMode = (): UpdateMode => updatesOn ? updatesDry ? "dry-run" : "live" : "off";
  let nothingMovingOf: ((w: Workspace) => NothingMovingEntry[]) | null = null;
  const listOf = (w: Workspace) => taskNudgesOn && nothingMovingOf && w.taskMovers !== false && w.taskAgents ? nothingMovingOf(w) : null;
  // 876.2: the finished-task count starts when it first runs with its switch on (no backlog at install).
  const doneStamp = firstRunStamp(join(directory, "rollup-done-since.json"));
  // 876.4: merges are said from here on, never the ones from before the update.
  const mergedStamp = firstRunStamp(join(directory, "rollup-merged-since.json"));
  // the-how-to-comes-once: an agent whose second agent starts work hears how to run agents, once per context (Coordination tips).
  const howTo = new HowTo(directory, {
    snapshot: () => store.snapshot(), rows: () => gateway.agentRows(), on: () => gate("coordination:how-to"),
    facts: () => ({ updates: updateMode() === "live", links: taskLinksOn }), changed: () => { void store.snapshot().then(writeScopes).catch(() => undefined); },
  });
  const writeScopes = scopeWriter(directory, { agent: w => prWorkflow.agentWorkflow(workspaceRepo(w), touchedRepos(w)), summary: state => workflowSummary([...knownRepos(state)].map(r => prWorkflow.agentMode(r))), runFile: w => gateway.outsideRuns?.file(w.id) ?? null, taskLinks: () => taskLinksOn, doneSince: async () => taskNudgesOn && updateMode() !== "live" ? doneStamp() : null, mergedSince: mergedStamp, taskUpdates: updateMode, howTo: w => howTo.text(w), howToLeads: () => howTo.leads(), dispositions: () => dispositionsOn ? (dispositionsDry ? "dry-run" : true) : false, nothingMoving: listOf });
  // Every write: scopes for the hooks, then any open brief whose questions are now all settled resolves (every answer
  // path writes here, so one check covers them all; tests/stale-brief.test.ts).
  // Not awaited: onChanged runs inside the store's write queue, and resolving a brief can write the store again
  // (settled), which would wait on this very queue forever (harness 2026-11-11: follow.answer-question timed out).
  // Invariant 280: the developer's free text left a card's questions open; the note for the turn-end check (server/replied-open.ts).
  const repliedOpen = new RepliedOpen(directory);
  // Issue #928: the card's open asks, for the UserPromptSubmit hook to name at the turn's start (server/replied-open.ts).
  const openAsks = new RepliedOpen(directory, Date.now, "asks");
  // The Assistant's asks ride the home feed (overseer status), so its panel, row and chat card move when one is asked or answered.
  let assistantSeen: Workspace | undefined;
  store.onChanged = async state => { mergeAsked(lastAskedFromHistory(state)); await writeScopes(state); if (state.assistant !== assistantSeen) { assistantSeen = state.assistant; feeds.home(); void overseer?.writeAsks().catch(() => undefined); } void inbox.questionsChanged(questionHolders(state)).catch(() => undefined); void repliedOpen.prune(state.workspaces).catch(() => undefined); void openAsks.prune(state.workspaces).catch(() => undefined); feeds.workspaces(); };
  const agentHooks = new AgentHooks(directory, clientEntry());
  // Whether Codex runs Follow-up's hooks (it skips one the developer hasn't reviewed in its /hooks): asked when a Codex
  // agent's turn starts, never at start-up (a-hook-codex-doesnt-run-falls-back).
  const codexHooks = new CodexHooks({ script: join(directory, "agent-hook.mjs") });
  /** How long a Codex session's open waits for Codex to say whether it runs Follow-up's hooks. */
  const CODEX_OPEN_WAIT_MS = 5_000;
  // The Codex home Codex agents use: the CODEX_HOME in Paseo's provider settings for Codex, else the worker's own.
  let codexHomeNow = codexHooks.codexHome;
  /** The HOME Codex agents get, which the hook command's `$HOME` expands to (undefined: the worker's own). */
  let codexUserHome: string | undefined;
  const codexHomeFor = async () => {
    const config = await paseoConfig() as { agents?: { providers?: Record<string, { env?: Record<string, string> } | null> } } | null;
    codexUserHome = config?.agents?.providers?.codex?.env?.HOME || undefined;
    return codexHomeNow = config?.agents?.providers?.codex?.env?.CODEX_HOME || codexHooks.codexHome;
  };
  const historyCache = HistoryCache.at(directory);
  const gateway = new PaseoGateway(undefined, undefined, undefined, historyCache);
  /** The daemon as the inbox sees it; its turnItems is the one timeline read per turn end (engine and inbox). */
  const turnTimeline = new TurnTimeline();
  gateway.turnTimeline = turnTimeline;
  const inboxDirectory = daemonDirectory(gateway.directory, undefined, turnTimeline);
  // a-hand-off-carries-its-task (server/task-links.ts): created agents wait for their first turn; it links the task named.
  let linkApi: PluginHandlerContext["paseo"] | null = null;
  const taskLinks = new TaskLinker({
    enabled: () => gate("task-links:link"),
    state: () => store.snapshot(),
    tail: (id, limit) => inboxDirectory.tailToStart(id, limit),
    workspaceOf: id => gateway.directory.cached(id)?.workspaceId ?? null,
    link: (ref, agent) => store.mutateWorkspace(ref.workspaceId, w => linkTask(w, ref.taskId, agent, new Date().toISOString())),
    tag: async (id, ref) => { await linkApi?.agents.ref(id).setMetadata({ [TASK_LINK_KEY]: { workspaceId: ref.workspaceId, taskId: ref.taskId } }); },
    now: () => Date.now(),
  });
  // Settings -> Agents: which agent each special role uses, in agents.json (defaults when absent).
  const agentSettings = new AgentSettingsStore(directory);
  void agentSettings.turnDispositionSettings().then(s => { if (s.dryRun !== dispositionsDry) { dispositionsDry = s.dryRun; void store.snapshot().then(writeScopes).catch(() => undefined); } }).catch(() => undefined);
  void agentSettings.taskUpdateSettings().then(s => { if (s.dryRun !== updatesDry) { updatesDry = s.dryRun; void store.snapshot().then(writeScopes).catch(() => undefined); } }).catch(() => undefined);
  // Outside runs (docs/outside-runs.md): another plugin's run per workspace, read on the engine's own tick, behind the
  // one switch Settings -> Agents -> "Show Progress runs" (agents.json enable_outside_runs; absent means on).
  // Paseo's plugin list: one cached read every reader shares (idle-daemon-reads-are-shared, server/plugin-list.ts).
  const pluginList = new PluginList<DaemonPluginRow>(() => withDaemon(async c => c.listPlugins ? await c.listPlugins() as DaemonPluginRow[] : null));
  const outsideRuns = new OutsideRuns();
  gateway.outsideRuns = outsideRuns;
  // A run file path that appears, moves or goes isn't store state: rewrite scopes.json for it (coalesced per tick), so
  // the hook knows where a run would start before one exists (a-bookkeeping-turn-asks-nothing).
  let scopesSoon: ReturnType<typeof setTimeout> | null = null;
  outsideRuns.onFileChanged = () => { scopesSoon ??= setTimeout(() => { scopesSoon = null; void store.snapshot().then(writeScopes).catch(() => undefined); }, 50); };
  // Whether the owner is installed and enabled (Paseo's plugin list, at most once a minute on the tick): its own pill
  // decides what Follow-up's pill leaves out, and an uninstalled owner's runs show nowhere.
  outsideRuns.listPlugins = () => pluginList.read();
  gateway.recoveryRole = () => agentSettings.role("recovery");
  // The main agent's own background job holds its repairs only while Wait for background jobs is on (Q96 = A).
  gateway.waitForJobs = () => gate("wait:run");
  // working-means-something-is-moving: the rows' switch, and the bounded tail reads for jobs that ended unheard.
  gateway.taskMovers = () => gate("task-movers:rows");
  gateway.parkedWakes = () => gate("parked-wakes:rows");
  gateway.endedJobs = new EndedJobs((id, limit) => (inboxDirectory.liveTail ?? inboxDirectory.tail)(id, limit));
  const graphite = new Graphite();
  const deployConfig = (repo: string) => prWorkflow.current().repos[repoKey(repo)]?.deploy;
  const deployments = new Deployments(undefined, undefined, undefined, undefined, deployConfig);
  // a-deploy-check-that-cant-work-says-so: how long each check has been failing, its one Home row, and the note an agent
  // gets when it makes a task wait for a deploy nobody can see.
  const deployHealth = new DeployHealth({ store: new DeployHealthStore(directory), configFor: deployConfig, onChange: () => feeds.home() });
  deployments.onRead = (repo, reason) => { if (!stopped) void deployHealth.read(repoKey(repo), reason).catch(() => undefined); };
  const deployNote = async (w: Workspace, o: Workspace["obligations"][number] | undefined): Promise<string | null> => {
    const repos = o ? deployWaits(o, w) : [];
    // The write is saved already; the first read of a check gets this long, a known answer comes at once.
    const faults: { repo: string; reason: string }[] = [];
    await settleWithin(Promise.all(repos.map(async repo => { const reason = await deployments.problem(repo); if (reason) faults.push({ repo, reason }); })), 3_000);
    const unset = o?.trigger?.event === "deploy" ? repos.filter(repo => !deployments.configured(repo)) : [];
    const silent: string[] = [];
    if (o && !o.trigger && o.untilReleased) await settleWithin(Promise.all([...new Set(o.afterPrs.flatMap(k => w.prs.find(p => p.key === k)?.repo ?? []))].map(async repo => { if (await prReleases.publishes(repo) === false) silent.push(repo); })), 3_000);
    return [silent.length ? agentText.noReleasesNote(silent) : null, faults.length ? agentText.deployNotWorkingNote(faults) : null, unset.length ? agentText.deployNoCheckNote(unset) : null].filter(Boolean).join(" ") || null;
  };
  const github = new Github(undefined, graphite, deployments);
  github.workflow = repo => prWorkflow.workflow(repo);
  // The developer's merge queue setting per repository (invariant 829); Settings and set_pr_workflow write it.
  github.queueSetting = repo => prWorkflow.queueSetting(repo);
  // A queue a repository shows by itself, where only an app may push to main (invariant 1234): read once, kept on disk.
  const labelQueues = new LabelQueues(directory, githubApi());
  void labelQueues.load();
  labelQueues.onChanged = repo => { github.fullReadNext(repoKey(repo)); prInboxKept?.queueChanged(); };
  github.labelQueues = labelQueues;
  const queueNext = new QueueNext(githubApi());
  queueNext.onChanged = () => prInboxKept?.queueChanged();
  github.queueNext = queueNext;
  // What moves while a PR waits in a label queue (invariant 1239): one read for the engine and the page.
  const queueReads = new QueueReads(githubApi(), {
    tracked: async () => (await store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => w.prs).flatMap(p => p.snapshot && (labelQueue(p.snapshot.queue) || statusOnly(p.snapshot.queue)) ? [{ repo: p.repo, number: p.number, head: p.snapshot.head, base: p.snapshot.base, labels: p.snapshot.labels ?? null, queue: p.snapshot.queue, state: prQueueState(p), check: p.snapshot.state === "OPEN" ? p.snapshot.queueCheck ?? null : null }] : []),
    waited: () => checkWatches.watched(), resting: owner => github.resting(owner), spent: (owner, rate) => github.noteBudget(owner, rate),
  });
  queueReads.onMoved = (keys, search) => {
    github.readNext(keys);
    if (search) prInboxKept?.queueChanged();
    // The engine's own read runs right before its pass; the page's asks for one.
    if (queueReads.looking()) void engine.nudge().catch(() => undefined);
  };
  github.queueReads = queueReads;
  workspaceRepos = gateway.workspaceRepos;
  prWorkflow.paths = async () => {
    const paths = new Map<string, string[]>();
    const add = (repo: string, path: string) => { const key = repoKey(repo); paths.set(key, [...(paths.get(key) ?? []), path]); };
    const state = await store.snapshot();
    for (const p of await gateway.directory.projects(60_000)) { const repo = await gitProjectRepo({ kind: p.projectKind, key: p.projectKey, path: p.projectRootPath }); if (repo && p.projectRootPath) add(repo, p.projectRootPath); }
    // Fallback: where tracked workspaces' agents work on that repository's PRs.
    for (const w of state.workspaces) for (const repo of new Set([...w.prs.map(p => p.repo), ...(workspaceRepos.get(w.id) ? [workspaceRepos.get(w.id)!] : [])])) for (const cwd of gateway.workspaceCwds.get(w.id) ?? []) add(repo, cwd);
    return paths;
  };
  prWorkflow.logins = () => githubApi().accounts();
  prWorkflow.onChanged = () => { void store.snapshot().then(state => store.onChanged(state)).catch(() => undefined); };
  const browser = new BrowserBridge();
  const reviewerStore = new ReviewerConfigStore(directory);
  const contextRequests = new ContextRequests(directory);
  /** Set once Telegram is wired below: a question asked there gets its answer back there (docs/channels.md#answers-come-back). */
  let relayChanged: (() => Promise<void>) | null = null;
  // Whether they belong on a line, and so are on their way to the Assistant (or straight there): nothing else tells of them.
  let relayDecided: ((agentId: string, workspaceId: string, questions: readonly Question[]) => Promise<boolean>) | null = null;
  /** The Assistant's card that came back (server/held-plans.ts): to the chat its last message is in. */
  let relayAgain: ((agentId: string, workspaceId: string, questions: readonly Question[]) => Promise<void>) | null = null;
  // The Assistant's side reads first: what a line still owed from before an update is in the file the line's own side settles.
  contextRequests.look = (agentId, o) => inboxDirectory.lookBack!(agentId, o);
  contextRequests.onChange = () => { feeds.home(); void answersChanged().catch(error => console.warn(`[follow-up] an answer for the Assistant waits: ${String((error as Error)?.message ?? error).slice(0, 200)}`)).then(() => relayChanged?.()).catch(error => telegramLog(`telegram: an answer couldn't go back: ${String((error as Error)?.message ?? error).slice(0, 200)}`)); };
  // an-ack-never-waits-on-the-disk (server/write-behind.ts): these files save behind the reply; one still failing after
  // SURFACE_AFTER attempts shows as the worker's error line until it lands.
  const writeHealth = new WriteHealth();
  const reviewerSuggestions = new ReviewerSuggestions();
  const actions = new PrActions(store, github, graphite, browser);
  actions.savedMethod = repo => mergeMethodFor(prWorkflow.current(), repo);
  const engine = new Engine(store, github, gateway);
  // parked-names-its-wake: a "later" answer keeps its question for later, in the developer's zone.
  engine.laterAnswers = () => gate("parked-wakes:later");
  engine.timeZone = () => deviceZone.value;
  // Wait for checks (docs/wait-for-checks.md): judged after each engine pass from the reads it made; a verdict is one
  // queued message. The agent is read from the directory's list (no load), live only when the list lacks it.
  const checkWatches = new CheckWatches(directory, {
    snapshot: () => store.snapshot(),
    quietSince: key => github.quietSince(key),
    unreadSince: key => github.unreadSince(key),
    readAt: key => github.askedAt(key),
    agent: async id => {
      const a = await gateway.directory.find(id);
      return a ? { status: a.status, archived: !!a.archivedAt, workspaceId: a.workspaceId ?? null } : null;
    },
    ended: watch => engine.waitEnded(watch),
    outside: new OutsideReads({ observe: (prs, o) => github.observe(prs, o), api: githubApi(), off: () => github.off(), resting: owner => github.resting(owner), spent: (owner, rate) => github.noteBudget(owner, rate) }),
  });
  engine.checkWatches = checkWatches;
  // a-repair-goes-to-the-prs-agent: who opened each PR, from the hook, the end of a turn and the histories discovery reads.
  const prOpeners = engine.openers = new PrOpeners(directory);
  // A turn that ends while the previous worker still holds the lock is noted once it is gone, not refused.
  const noteOpened = (agentId: string, items: readonly unknown[]) => void ready.then(() => prOpeners.read(agentId, items)).catch(() => undefined);
  turnTimeline.whole = noteOpened; gateway.opened = noteOpened;
  // Scheduled tasks (a-scheduled-task-arrives-once-at-its-time): a task's time trigger goes out once, at its time,
  // Auto-send or not; the agent is read the same way as for a checks verdict (no load).
  const scheduledTasks = new ScheduledTasks({
    snapshot: () => store.snapshot(),
    mutateWorkspace: (id, work) => store.mutateWorkspace(id, work),
    agent: async id => {
      // A held pass never lists Paseo's agents: one the directory doesn't have is unknown until the hold ends.
      if (!gateway.directory.cached(id) && governor.level() !== "ok") throw new Error("not read while the machine is busy");
      const a = await gateway.directory.find(id);
      return a ? { status: a.status, archived: !!a.archivedAt, workspaceId: a.workspaceId ?? null, parentAgentId: a.parentAgentId ?? a.labels?.["paseo.parent-agent-id"] ?? null } : null;
    },
    toOwner: () => gate("parked-wakes:owner"),
    running: () => ({ startedAt, held: governor.heldSpans() }),
    hold: () => { const level = governor.level(); return level === "ok" ? null : level; },
    loaded: id => gateway.directory.loadedNow(id),
  });
  // The job register (Follow-up activity) times each pass of the scheduled tasks; the engine calls it after every tick.
  engine.scheduledTasks = { evaluate: ids => jobRuns().track("scheduled-tasks", () => scheduledTasks.evaluate(ids), () => Date.now() + TICK_MS) };
  // One list of tasks nothing moves (server/stop-clock.ts): since when nothing moves each one, read after each pass, at
  // most once a minute, behind its switch. It sends nothing.
  const stopClock = new StopClock(directory, {
    snapshot: () => store.snapshot(),
    enabled: async () => (taskNudgesOn = await gate("task-nudges:list")),
    watches: async () => (await checkWatches.forChecks()).map(x => ({ agentId: x.agentId, prKey: x.prKey, until: x.until })),
    changed: () => { scopesSoon ??= setTimeout(() => { scopesSoon = null; void store.snapshot().then(writeScopes).catch(() => undefined); }, 50); },
  });
  // The task is the report (server/task-updates.ts): the main agent's one message while it stays idle, and dropping the
  // marks of updates it heard. In its dry run (it ships on) every text only goes to task-updates.jsonl.
  const taskUpdates = new TaskUpdates(directory, {
    snapshot: () => store.snapshot(),
    mode: async () => { updatesOn = await gate("task-updates:say"); return updateMode(); },
    agent: async id => {
      const a = await gateway.directory.find(id);
      return a ? { status: a.status, archived: !!a.archivedAt } : null;
    },
    clear: (id, heard) => store.mutateWorkspace(id, w => { if (heard) clearHeard(w, heard); else for (const o of w.obligations) delete o.unheard; }),
  });
  engine.taskUpdates = taskUpdates;
  // A waiting task wakes its own agent (server/wait-wakes.ts): what it waited for, once, a few minutes after it happened.
  // In its dry run (it ships on) every message only goes to wait-wakes.jsonl.
  const prReleases = new PrReleases({
    rest: (repo, path) => withGithub({ path: "deploy-check", priority: "background" }, () => githubApi().rest(repo, path)),
    github: repo => forgeOf(repo) === "github", mutate: (id, work) => store.mutateWorkspace(id, work),
  });
  const waitWakes = new WaitWakes(directory, {
    snapshot: () => store.snapshot(),
    mode: async () => await gate("parked-wakes:facts") ? (await agentSettings.parkedWakeSettings()).dryRun ? "dry-run" : "live" : "off",
    agent: id => gateway.repairAgent(id, { fresh: true }),
    held: () => engine.autoSendsHeld(),
    releases: (state, wakes) => prReleases.pass(state, wakes),
  });
  engine.waitWakes = waitWakes;
  nothingMovingOf = w => stopClock.nothingMoving(w.id);
  // Landed work closes itself (server/landed-closes.ts, landed-work-closes-itself): planned after each pass, at most
  // every 5 min, behind its switch; while dry run is on (it ships on) every close is only logged to landed-closes.jsonl.
  // A live close writes the task done with its notice; nothing is sent to any agent (985.2).
  const landedCloses = new LandedCloses(directory, {
    snapshot: () => store.snapshot(),
    enabled: () => gate("landed-closes:close"),
    settings: () => agentSettings.landedCloseSettings(),
    watches: async () => (await checkWatches.forChecks()).map(x => ({ agentId: x.agentId, prKey: x.prKey, until: x.until })),
    readRelease: releaseReader({ rest: (repo, path) => withGithub({ path: "deploy-check", priority: "background" }, () => githubApi().rest(repo, path)) }),
    close: async (closes, now) => {
      const made: typeof closes[number][] = [];
      await store.mutate(state => {
        for (const c of closes) {
          const w = state.workspaces.find(x => x.id === c.workspaceId);
          const o = w?.obligations.find(x => x.id === c.taskId);
          // The task changed since the plan read it: the next pass looks again.
          if (!w || !o || o.revision !== c.revision || !closable(o)) continue;
          const at = new Date(now).toISOString();
          o.status = "done"; o.evidence = c.evidence; o.finishedAt = at; o.revision++;
          o.closedBy = { at, landedAt: c.landedAt, notice: c.notice };
          delete o.recheckAt; delete o.ask; delete o.need; delete o.blockedAt;
          // The main agent hears it with its next turn, unless the task was its own (its close notice says it then).
          if (updatesOn && o.workingAgentId && o.workingAgentId !== w.mainAgentId) noteUpdate(w, o, null, null, now);
          made.push(c);
          changed(w);
        }
      });
      return made;
    },
  });
  engine.landedCloses = landedCloses;
  // Finished workspaces leave (shared/finish.ts): the git part of `finished`, read by the worker outside any agent.
  const finishGit = new FinishGitReader({
    snapshot: () => store.snapshot(),
    cwds: id => gateway.workspaceCwds.get(id) ?? [],
    write: writeFinishGit(store),
  });
  engine.finishGit = finishGit;
  engine.stopClock = stopClock;
  engine.wording = { reviewFix: repo => commandName(prWorkflow.reviewFix(repo)), reviewComments: repo => prWorkflow.reviewComments(repo), gitlabReplies: repo => prWorkflow.gitlabReplies(repo), wakesSince: waitWakes.liveSince };
  actions.settleTasks = w => engine.settleTasks(w);
  const governor = new Governor();
  const linkedStore = new LinkedStore(directory);
  const cards = new Cards(new CardsStore(directory), directory);
  const linked = new LinkedService({ store: linkedStore, sources: liveLinkedSources(undefined, { serverOf: async (key, url) => await linearQueue?.serverOf(key, url) ?? null, get: (key, server) => linearIssues.get(key, server) }), roomForBackground: async () => governor.allowsBackground(),
    workspaces: async () => (await store.snapshot()).workspaces,
    titlesChanged: async (titles: TitleIndex) => {
      for (const w of (await store.snapshot()).workspaces) {
        if (!w.enable_tracking) continue;
        if (workspaceNeedsTitles(w, titles)) await store.mutateWorkspace(w.id, current => { fillWorkspaceTitles(current, titles); });
      }
    },
  });
  // Where each agent's chat is, asked of Paseo (server/agent-records.ts); one list serves every pass over many agents.
  const agentRecords = new AgentRecords({ connect: withDaemon, directory: gateway.directory });
  const transcriptTitles = new TranscriptTitleLookup({ store: new TranscriptTitleStore(directory), paths: async (workspaces, priority) => trackedTitleTranscripts(await agentRecords.all({ background: true }), workspaces, undefined, priority) });
  // Extraction rides discovery's own timeline batch (loaded agents only): no extra reads (shared/linked-extract.ts).
  gateway.linkRefs = batch => void linked.note(batch).catch(() => undefined);
  const listCache = new ListCache();
  engine.paused = () => !governor.allowsBackground();
  // PR statistics (docs/pr-stats.md): every request through the stats gate, which reads and feeds the PR poller's budget.
  const prStats = new PrStats({ directory, api: githubApi(), githubOff: () => github.off(), onRun: r => r.ok ? jobRuns().ok("pr-stats") : jobRuns().fail("pr-stats", r.error), clientTimeZone: () => deviceZone.value, graphite: repo => prWorkflow.cachedWorkflow(repo) === "graphite",
    gate: { budget: owner => github.budget(owner), noteRateLimit: (owner, rate) => github.noteRateLimit(owner, rate), noteLimited: (owner, at) => github.noteLimited(owner, at), allowsBackground: () => governor.allowsBackground() } });
  engine.autoSendsHeld = () => onboarding.holdsAutoSends();
  const archive = batchArchive(directory);
  engine.archive = archive;
  engine.statusCheck = statusCheck(join(directory, "status-diagnostics.jsonl"), undefined, startedAt);
  const usage = new UsageReader(paseoHome);
  // Unknown is not off: an unreadable document keeps the inbox on with its defaults.
  const inboxSettings = async () => { try { const state = await displaySettings.read(); if (state.status === "ready") return state.values; } catch {} return displayPreferences.schema.parse({}); };
  /** The Display document as agents' tool lists read it: the archive review's tools go while its setting is Off (review-ships-off). */
  const agentSwitches = async () => ({ ...await inboxSettings(), enable_archive_review: !!(await store.snapshot()).archive_review });
  /** Display `enable_summaries` (off-means-fully-off): false only on an explicit off. */
  // The big features' switches (shared/features.mjs, invariant 242): every gate below asks `gate("<feature>:<what>")`.
  const features = new FeatureSwitches({
    display: async () => await inboxSettings() as Record<string, unknown>,
    agents: async () => (await agentSettings.load()).file as unknown as Record<string, unknown>,
    install: () => onboarding.init().then(f => f.install, () => null),
    writeDisplay: async (field, value) => { const now = await displayBridge.read(); await displayBridge.write(now.revision, { ...now.values, [field]: value }); },
    writeAgents: async (field, value) => { if (field === "enable_wait") await agentSettings.setWait(value); else if (field === "enable_outside_runs") await agentSettings.setOutsideRuns(value); else if (field === "enable_keep_tasks") await agentSettings.setKeepTasks(value); else if (field === "enable_coordination_tips") await agentSettings.setCoordinationTips(value); else if (field === "enable_task_links") await agentSettings.setTaskLinks(value); else if (field === "enable_task_movers") await agentSettings.setTaskMovers(value); else if (field === "enable_task_nudges") await agentSettings.setTaskNudges(value); else if (field === "enable_task_updates") await agentSettings.setTaskUpdates(value); else if (field === "enable_landed_closes") await agentSettings.setLandedCloses(value); else if (field === "enable_turn_dispositions") await agentSettings.setTurnDispositions(value); else if (field === "enable_parked_wakes") await agentSettings.setParkedWakes(value); else throw new Error(`No agents.json switch ${field}.`); },
  });
  const gate = (id: string) => features.gateOrDefault(id);
  // Progress runs: the engine's reader keeps its own copy of the switch, set here and on every set-feature.
  void gate("progress:read").then(v => { outsideRuns.enabled = v; });
  // a-hand-off-carries-its-task: the hook's open task ids in scopes.json follow the switch (rewritten when it moves).
  void gate("task-links:line").then(v => { taskLinksOn = v; });
  void gate("task-updates:say").then(v => { if (v !== updatesOn) { updatesOn = v; void store.snapshot().then(writeScopes).catch(() => undefined); } });
  void gate("task-nudges:list").then(v => { taskNudgesOn = v; });
  // every-developer-turn-has-a-disposition: the hook asks scopes.json `dispositions` (rewritten when the switch moves).
  void gate("turn-dispositions:line").then(v => { if (v !== dispositionsOn) { dispositionsOn = v; void store.snapshot().then(writeScopes).catch(() => undefined); } });
  const summariesOn = () => gate("summaries:run");
  // The brief's timeline rows need a plugin session: our own RPC's (server/plugin-call.ts).
  type PaseoApi = LastingApi;
  // The rows Follow-up adds to a chat: Paseo takes those only from a plugin's own client, so in a call to itself.
  const asPlugin = pluginCall<PluginHandlerContext["paseo"]>(() => withDaemon(client => invokeSelf(id => client.invokePluginRpc(id, pluginCallRpc.name, {}))));
  // Straight to the host, never into `handlers`: the in-process path has no plugin client to give.
  server.handle(pluginCallRpc, (_input, { paseo }) => asPlugin.serve(paseo));
  const briefTimeline = new BriefTimeline({
    loaded: id => isLoaded(gateway.directory.cached(id))
      ? withDaemon(async client => (await client.fetchAgent(id))?.agent ?? null)
      : Promise.resolve(null),
    current: id => inbox.brief(id),
    sealed: (id, briefId) => inbox.sealed(id, briefId),
    // The Assistant's chat is questions and answers: a finish that asks nothing draws no card there (docs/assistant-cards.md).
    quiet: async id => !!overseer && (await overseer.state()).agentId === id,
    append: async (agentId, brief) => {
      await asPlugin.run(paseo => paseo.agents.ref(agentId).timeline.append({ type: "plugin", id: brief.id, kind: BRIEF_KIND, version: BRIEF_VERSION, data: brief }));
    },
    enabled: async () => (await inboxSettings()).enable_chat_cards !== false,
  });
  // Discovery already reads agent metadata. Its updates are the retry signal, including idle agents reloaded
  // without a turn. No per-agent observer, poll or timeline read is added.
  // The day's chat card in the Overseer's chat (server/daily-message.ts DayTimeline): the same rule, its own pending card.
  const dailyMessageStore = new DailyMessageStore(directory);
  // one-assistant-on-one-host (invariant 478, server/fleet.ts): what the app told this worker about the fleet. Never
  // told (one host, an older app), this worker runs everything; told another host has the Assistant, it skips the
  // one-host jobs below (the Assistant, the morning round, the daily message, the ranker, PR statistics, the PR warm).
  const fleet = new FleetStore({ directory });
  const oneHost = () => fleet.runsHere();
  let dailyMessages: DailyMessages | null = null;
  const dayTimeline = new DayTimeline({
    overseer: async () => (await overseer?.state())?.agentId ?? null,
    loaded: id => isLoaded(gateway.directory.cached(id))
      ? withDaemon(async client => (await client.fetchAgent(id))?.agent ?? null)
      : Promise.resolve(null),
    append: async (agentId, card) => {
      await asPlugin.run(paseo => paseo.agents.ref(agentId).timeline.append({ type: "plugin", id: `day:${card.day}`, kind: DAY_CARD_KIND, version: DAY_CARD_VERSION, data: card }));
    },
    today: async () => zoned(Date.now(), (await briefClock()).timeZone).day,
    enabled: async () => (await inboxSettings()).enable_chat_cards !== false,
  });
  // The card in an agent's chat the first time its session opens without Follow-up's tools (tools-off-shows-where-you-look).
  const toolsOffCards = new ToolsOffCards(join(directory, "tools-off-cards.json"), {
    loaded: id => isLoaded(gateway.directory.cached(id))
      ? withDaemon(async client => (await client.fetchAgent(id))?.agent ?? null)
      : Promise.resolve(null),
    append: async (agentId, card) => {
      await asPlugin.run(paseo => paseo.agents.ref(agentId).timeline.append({ type: "plugin", id: `tools-off:${agentId}`, kind: TOOLS_OFF_KIND, version: TOOLS_OFF_VERSION, data: card }));
    },
    enabled: async () => (await inboxSettings()).enable_chat_cards !== false,
  });
  gateway.directory.onAgentsChanged = () => { void briefTimeline.changed(); void dayTimeline.changed(); void toolsOffCards.changed(); };
  // background-only-workspaces-never-list: every agent the directory sees (helpers too) tells the memo its workspace's
  // kind; a helper-only workspace is a background workspace everywhere (Home's feed), listed only with Show background on.
  const helperWorkspaces = new HelperWorkspaces(directory, () => feeds.home());
  // `peek` first: a read may run inside a change of the store, which `snapshot` would wait for.
  gateway.directory.follows = async () => (store.peek() ?? await store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived);
  gateway.directory.onAgentsSeen = agents => helperWorkspaces.see(agents);
  /** The helper-only workspaces now: from the memo, the directory's live agents and the workspaces Follow-up tracks. */
  const helperOnlyNow = async (): Promise<string[]> => {
    const rows = gateway.directory.snapshot();
    const tracked = (await store.snapshot()).workspaces.filter(w => !w.archived).map(w => w.id);
    return helperWorkspaces.hidden(rows?.agents.map(r => r.agent) ?? [], tracked);
  };
  // heartbeat.json's `directory`: whether a re-read is owed, written when it flips (the-idle-window-starts-with-a-clean-directory).
  gateway.directory.onPending = pending => { void writeHeartbeat(join(directory, "heartbeat.json"), { directory: { pending, at: Date.now() } }).catch(() => undefined); };
  let catalogKicked = false;
  const seen = () => {
    // The first event or call from Paseo: read the provider catalog once in the background, so a helper left on its default runs
    // on a provider Paseo has from its first job (runnableRole), without any RPC waiting on it.
    if (!catalogKicked) { catalogKicked = true; queueMicrotask(() => void providerCatalog.read().catch(() => undefined)); }
    void briefTimeline.changed(); void dayTimeline.changed(); void toolsOffCards.changed();
  };
  const needsYouPath = (agentId: string) => join(directory, "hook-state", `needs-you-${agentId}.json`);
  // The Assistant's record counts as its own (invariant 1153): its brief links the questions its needs_you made.
  const trackedMain = async (agentId: string) => { const s = await store.snapshot(); return s.workspaces.find(w => w.enable_tracking && !w.archived && w.mainAgentId === agentId) ?? (s.assistant?.mainAgentId === agentId ? s.assistant : null); };
  let overseer: Overseer | null = null;
  // The Assistant's handoffs (assistant-hands-big-work-to-a-workspace): built with the Assistant, below.
  let handoffs: Handoffs | null = null;
  // What the Assistant asked an agent for the developer comes back to it (answers-come-back-to-the-assistant): built on the first such request.
  let answersKept: import("./server/answers-back").AnswersBack | null = null;
  let answersMade: Promise<import("./server/answers-back").AnswersBack> | null = null;
  // What the developer wrote on a line, kept until the Assistant answered it (a-line-message-is-kept-until-answered):
  // built with the first such message, or at start when some are still owed.
  const owedFile = join(directory, "owed.json");
  let owedKept: import("./server/line-owed").LineOwed | null = null;
  let owedMade: Promise<import("./server/line-owed").LineOwed> | null = null;
  const lineOwed = () => owedMade ??= import("./server/line-owed").then(({ LineOwed }) => {
    owedKept = new LineOwed({
      directory, scale: queue.scale, timeZone: () => deviceZone.value, log: line => console.warn(`[follow-up] ${line}`),
      agent: async () => (await overseer?.state().catch(() => null))?.agentId ?? null,
      // A turn from before this worker started is known only from Paseo's list, without when it began.
      turn: id => turnsSeen.open(id) ? { at: turnStartedAt.get(id) ?? null } : !turnsSeen.known(id) && gateway.directory.cached(id)?.status === "running" ? { at: null } : null,
      again: async (id, turnId, words, began) => { const items = await inboxDirectory.turnAgain!(id, turnId); return !items.length ? null : compactionOnly(items) ? "compacted" : words === null || (began ? tookUp : readInTurn)(items, words) ? "worked" : "missed"; },
      away: async line => overseer ? overseer.away(line) : null,
      send: m => handToAssistant(m.text, m.key, m.images, m.notice),
      item: async key => {
        const i = await queue.taken(key, key);
        if (!i) return null;
        const gone = i.state === "failed" && !!i.gone || i.state === "cancelled" && i.reason === AGENT_ARCHIVED;
        return { state: gone ? "gone" : i.state === "sent" || i.state === "cancelled" ? i.state : "waiting", reason: i.reason ?? null, leftAt: i.envelope ? Date.parse(i.envelope.at) : null, behind: i.receipt?.deliveryStatus === "queued", to: i.to ?? null };
      },
      guard: async id => {
        const pause = await sessionGuardHolds(id).catch(() => undefined);
        const until = Date.parse(pause?.anchorResetsAt ?? "");
        return pause ? { until: Number.isFinite(until) ? until : null } : null;
      },
      resets: async provider => { const u = await usage.read().catch(() => null), at = u?.available ? quotaResetsAt(u.accounts, provider, Date.now()) : null; return at ? Date.parse(at) : null; },
      theirs: async (line, chat) => {
        if (line === "slack") { const dm = await gate("slack:run") && existsSync(slackInboundFile) ? await (await slackInbound()).dm() : null; return dm === null ? null : dm === chat; }
        const chats = await telegram.chats();
        return !chats.length ? null : chat === null || chats.some(c => String(c.chatId) === chat);
      },
      post: async (line, chat, thread, text, key) => {
        if (line === "slack") await (await slackInbound()).reply(text, key, { kind: "assistant" }, thread, [], true);
        else await (await telegramInbound()).reply(Number(chat), (await import("./server/telegram-text")).botText.escaped(text), key, { kind: "assistant" }); // their own chat: someone is paired
      },
      withdraw: async key => {
        const i = await queue.taken(key, key);
        if (!i || i.state === "cancelled") return true;
        return queue.withdraw(i.id, "It goes to the developer without the Assistant.");
      },
      straight: o => goStraight(o),
      drop: images => imageStore.remove(images),
    });
    if (stopped) owedKept.stop();
    return owedKept;
  });
  // Decisions about what the developer asked for on a line, on their way to the Assistant
  // (decisions-go-through-the-assistant): built with the first one, or at start when some still wait.
  const bundleFile = join(directory, "decision-bundle.json");
  let bundleKept: import("./server/decision-bundle").DecisionBundle | null = null;
  let bundleMade: Promise<import("./server/decision-bundle").DecisionBundle> | null = null;
  const decisionBundle = () => bundleMade ??= import("./server/decision-bundle").then(({ DecisionBundle }) => {
    bundleKept = new DecisionBundle({
      directory, scale: queue.scale, log: line => console.warn(`[follow-up] ${line}`),
      row: async (workspaceId, id) => questionHolders(await store.snapshot()).find(w => w.id === workspaceId)?.questions?.find(q => q.id === id) ?? null,
      assistant: async () => { if (!overseer) throw new Error("The Assistant isn't ready yet."); return await overseer.away() ? null : (await overseer.state()).agentId; },
      tell: async (line, items, key) => {
        const [{ decisionReport }, { reportedDecision }] = await Promise.all([import("./shared/decision-report"), import("./server/decision-links")]);
        const server = await serverIdFrom(paseoHome)();
        await tellAssistant(decisionReport({ line, items: await Promise.all(items.map(async d => reportedDecision(d, {
          name: await workspaceName(d.workspaceId), link: workspaceLink(server, d.workspaceId), prs: await decisionPrs(d.workspaceId), cards: await decisionCards(d.workspaceId).catch(() => []),
        }))) }), key, async () => items[0]!.route.chatId);
      },
      direct: async (d, row) => { await decisionDirect(d.line, d.route, d.agentId, d.workspaceId, row); },
    });
    if (stopped) bundleKept.stop();
    return bundleKept;
  });
  /** Agents opened decisions: to the line they were asked for on, else (work the Assistant handed over) a word to the Assistant that points at the card. */
  const decisionsOpened = async (agentId: string, workspaceId: string, questions: readonly Question[]): Promise<void> => {
    const taken = await relayDecided?.(agentId, workspaceId, questions).catch(error => { console.warn(`[follow-up] a decision couldn't go to its line: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return false; });
    if (!taken) await handoffs?.asked(workspaceId, questions).catch(() => undefined);
  };
  const answersChanged = async () => {
    const requests = await contextRequests.list();
    if (stopped || !requests.some(r => r.via === "assistant")) return;
    await (await (answersMade ??= import("./server/answers-back").then(({ AnswersBack }) => answersKept = new AnswersBack({ directory, tell: (text, key, id) => tellAssistant(text, key, () => telegramAskedIn(id)), name: workspaceName, working: id => turnsSeen.open(id) || gateway.directory.cached(id)?.status === "running", log: line => console.warn(`[follow-up] ${line}`) })))).changed(requests);
  };
  /** Paseo's agent list was read: a question whose agent is gone from it closes (server/context-requests.ts closeGone). */
  const closeGoneAsks = async () => {
    await ready; const rows = gateway.directory.snapshot();
    if (stopped || loadError || !rows || !(await contextRequests.owing()).size) return;
    await answersChanged().catch(() => undefined); // what is open is known before it closes
    await contextRequests.closeGone(allAgents(rows), id => withDaemon(client => gateway.directory.live(client, id)));
  };
  let ranker: Ranker | null = null;
  let linearQueue: LinearQueue | null = null;
  let morningBrief: MorningBrief | null = null;
  let briefSources: BriefSources | null = null;
  let sourceSetup: SourceSetup | null = null;
  let connectTools: ConnectTools | null = null;
  let compass: Compass | null = null;
  // Whether an app client is open (set once the home feed exists), and when a 0.15 client last polled priorities.
  let appOpen: () => boolean = () => false;
  let polledAt = 0;
  // Who sent a message (server/inbox-classifier.ts): the inbox and the Overseer's new-workspace gate read one ledger.
  const fromFiles = fileSources(paseoHome, async () => (await inbox.store.snapshot()).ledger);
  const senderSources: Sources = { ...fromFiles, typed: (agentId, text, at) => dispatcher.typedFor(agentId, text, at), vouched: voucher((plugin, method, input) => callPlugin(plugin, method, input)) };
  // The main agent's load (docs/coordination.md section 3): fed by the inbox's turn-start classification, read on demand.
  const turnLoad = new TurnLoad();
  const inbox: Inbox = new Inbox(directory, {
    writeMs: INBOX_WRITE_MS,
    load: turnLoad, loadThreshold: () => agentSettings.agentMessagesPerHour(),
    enabled: inboxSettings,
    full: {
      smart: async provider => smartHandles(await smartCompactions(), baseProvider(provider)),
      // Only a list that was read and lacks it says no: a provider Follow-up never asked may well have it.
      canCompact: async agentId => { const c = await agentCommands.answer(agentId, { waitMs: 5_000 }); return !c.commands.length || c.commands.some(x => x.name === "compact"); },
      look: () => fullConversations.look(),
    },
    overseer: async () => (await overseer?.state())?.agentId ?? null,
    // Declared further down (it needs the write-health and plugin caller): read only once requests run.
    alerted: () => alerts.agents(),
    briefs: {
      sink: (agentId, brief) => briefTimeline.sink(agentId, brief),
      async call(agentId) {
        if (!/^[\w-]+$/.test(agentId)) return null;
        try { return JSON.parse(await readFile(needsYouPath(agentId), "utf8")) as NeedsYouRecord; } catch { return null; }
      },
      async pr(agentId, event) {
        const w = (await store.snapshot()).workspaces.find(w => w.enable_tracking && !w.archived && (w.mainAgentId === agentId || w.prs.some(p => p.registeredAgentId === agentId)));
        return prState(w, agentId, event ?? null);
      },
      async prs(agentId) {
        return prStates((await store.snapshot()).workspaces.find(w => w.enable_tracking && !w.archived && (w.mainAgentId === agentId || w.prs.some(p => p.registeredAgentId === agentId))));
      },
      async workspaceId(agentId) { return (await trackedMain(agentId))?.id ?? null; },
      // Invariant 905: a turn that asked questions and ended without needs_you has them as its ask.
      async turnQuestions(agentId, since, until, turnId, heard) {
        const w = await trackedMain(agentId);
        return w ? turnQuestionsRecord(w, agentId, since, until, Date.now(), turnId, heard) : null;
      },
      // Decisions stored as questions follow the brief: a picked option is the developer's answer; a brief the agent
      // moved past closes its still-open questions so the panel doesn't keep stale ones.
      async sentByDeveloper(agentId, text) {
        const w = agentTrackedWorkspace(await store.snapshot(), agentId);
        if (w && anyAnsweredInChat(w.questions, [text])) await settleFromChat(store, w.id, agentId, [text]);
      },
      async settlePicks(agentId, items) {
        await settlePicks(store, agentId, items, senderSources);
        await inbox.questionsChanged(questionHolders(await store.snapshot()));
      },
      // invariant 300: what the worker's whole store says of a brief's linked questions, so a pick a stale screen
      // shows for one already answered or removed is refused, whatever the screen's bounded history held.
      async settledQuestions(workspaceId, ids, picking) {
        const w = holderOf(await store.snapshot(), workspaceId);
        // a-press-runs-its-plan: only the question's own answer runs a start, so a brief's copy of it never stands in.
        const starts = picking ? w?.questions.find(q => ids.includes(q.id) && !q.answer && !q.closed && (q.plans?.length || q.acts?.length)) : null;
        if (starts) throw new Error(`${starts.id} does something when pressed, so nothing was sent. Answer it on its own card, or reload to see it.`);
        return new Map((w?.questions ?? []).filter(q => ids.includes(q.id) && (q.answer || q.closed)).map(q => [q.id, q.answer ? "answered" as const : q.closed!.dismissed ? "removed" as const : "closed" as const]));
      },
      async replied(agentId, ids) {
        await repliedOpen.note(agentId, ids, (await trackedMain(agentId))?.questions ?? []);
      },
      async asks(agentId, ids) {
        await openAsks.note(agentId, ids, (await trackedMain(agentId))?.questions ?? []);
      },
      beside(agentId, brief) {
        const s = store.peek();
        const w = s && brief.workspaceId ? holderOf(s, brief.workspaceId) : undefined;
        return w ? cardItemKeys(w, agentId, brief, Date.now()) : [];
      },
      async settled(agentId, brief) {
        if (brief.state !== "answered" && brief.state !== "superseded") return;
        const latest = await readFile(needsYouPath(agentId), "utf8").then(t => JSON.parse(t) as NeedsYouRecord).catch(() => null);
        await store.mutate(state => {
          const w = state.workspaces.find(w => w.enable_tracking && w.mainAgentId === agentId);
          if (!w) return;
          const at = brief.outcomeAt ?? new Date().toISOString();
          // A question this agent still points at (its newest needs_you), or one it asked with ask_question, outlives
          // an old brief: only the brief's own decisions close with it.
          const current = new Set(latest?.questionIds ?? []);
          for (const d of brief.decisions) {
            const q = w.questions.find(q => q.id === d.id && brief.questionIds.includes(q.id));
            if (!q || q.answer || q.closed) continue;
            if (brief.state === "superseded" && (current.has(q.id) || q.via === "ask")) continue;
            // The card's answer is the developer's only when they clicked it; an agent's brief_action stays the agent's.
            const agentBy = brief.answeredBy?.startsWith("agent:") ? brief.answeredBy.slice("agent:".length) : null;
            if (brief.state === "answered" && d.chosen) q.answer = { choice: d.chosen, ...(d.words ? { words: d.words } : {}), at, ...(agentBy ? { by: "agent" as const, agentId: agentBy } : { by: "developer" as const }), delivery: { state: "sent", to: agentId, messageId: null, at, reason: null } };
            else if (brief.state === "superseded") closeAsk(q, { at, reason: "The agent kept going past this brief.", by: null });
          }
        });
      },
    },
    directory: inboxDirectory,
    sources: senderSources,
    // Invariant 494: a quota stop's reset time, and whether Session Guard protects the agent (the row's hint line).
    usage: () => usage.read(),
    quotaHint: async agentId => quotaHintOf(await callPlugin("smart-session", "smart-session.guard.agent", { agentId })),
    guard: async () => {
      try { const state = JSON.parse(await readFile(guardPath(paseoHome), "utf8")); return state?.version === 1 && Array.isArray(state.pauses) ? state.pauses as GuardPause[] : null; }
      catch { return null; }
    },
  });
  onBeforeSend((agentId, messageId, by) => inbox.noteDelivery(agentId, messageId, by === "developer" || by?.startsWith("agent:") ? by as "developer" | `agent:${string}` : undefined, by === "developer" ? queue.writtenAt(messageId) : undefined));
  // a-message-is-saved-before-sent-and-arrives-once: every message to an agent goes through one queue (queue.json).
  // Pasted images (every-agent-field-takes-images): files under images/, refs on the queue item and the dispatch record.
  const imageStore = new ImageStore(directory);
  engine.answerPictures = imageStore;
  trustHarnessImageProviders(directory);
  // Other plugins' asks (follow.attention-set, server/alerts.ts): the button calls the owning plugin through the
  // kit's callPlugin on the shared daemon connection (a-worker-builds-one-daemon-client).
  const callPlugin = pluginCaller((plugin, method, input) => withDaemon(client => (client as unknown as { invokePluginRpc: (p: string, m: string, i: unknown) => Promise<unknown> }).invokePluginRpc(plugin, method, input)), { absentTtlMs: 0 });
  // Forgejo PRs through paseo-forgejo (invariant 1004): asked only when Paseo's plugin list shows it installed.
  github.forgejo = new Forgejo(async () => forgejoInstalled(await pluginList.read()), input => callPlugin(FORGEJO_PLUGIN_ID, FORGEJO_DETAIL_RPC, input, { timeoutMs: FORGEJO_TIMEOUT_MS }));
  // Secret requests (server/secret-requests.ts, invariant 930): the kit's store at <paseo home>/secrets, the same
  // root and layout as Attach Secrets, and one guard per root (whichever plugin holds the lease serves it).
  const secretStore = createSecretStore({ root: join(paseoHome, "secrets") });
  const secretGuard = new SecretGuard({ pluginId: "follow-up", store: secretStore, paseoHome, log: m => console.warn(`[follow-up] secrets ${m}`) });
  // A secret an agent gives the developer (show_card block `secret`, server/secret-gives.ts): the same store, lifetime
  // and guard as a requested one.
  cards.setSecretGiving({
    store: secretStore,
    lifetime: async () => { try { const s = await questionSettings.read(); return secretLifetimeOf(s.status === "ready" ? (s.values as { secret_lifetime?: unknown }).secret_lifetime : undefined); } catch { return secretLifetimeOf(undefined); } },
    written: () => void secretGuard.sync().catch(() => undefined),
  });
  /** The Assistant that runs now, by its own record (never by label: an earlier one keeps its label). */
  const currentAssistant = async (): Promise<string | null> => overseer ? (await overseer.state()).agentId : null;
  const secretRequests = new SecretRequests({
    directory, store: secretStore, guard: secretGuard,
    lifetime: async () => { try { const s = await questionSettings.read(); return secretLifetimeOf(s.status === "ready" ? (s.values as { secret_lifetime?: unknown }).secret_lifetime : undefined); } catch { return secretLifetimeOf(undefined); } },
    tell: (agentId, text) => enqueueMessage(agentId, text, randomUUID()),
    assistant: currentAssistant,
    changed: () => void publishSecretRows(),
    host: () => fleet.record()?.hosts.find(h => h.id === fleet.record()?.here)?.label ?? hostname(),
  });
  // Follow-up's own rows ride the alerts it holds for other plugins, under the source "follow-up", which no other
  // plugin may send (follow.attention-set refuses it). Sent again well inside the longest row lifetime.
  const publishSecretRows = async () => {
    try { await alerts.set({ source: SECRET_SOURCE, ttlMs: ALERT_TTL.max, items: await secretRequests.rows() }); }
    catch (error) { console.warn(`[follow-up] secret rows: ${error instanceof Error ? error.message : error}`); }
  };
  // Housekeeping (every 10 minutes, and when a workspace is archived): requests of archived workspaces close and their
  // files go, expired files go, the rows are sent again well inside their lifetime and the guard's lease is renewed.
  const tidySecrets = async (archived?: string) => {
    // The Assistant's record too: it is beside the list, so its requests would close as if its workspace were gone.
    const live = new Set(questionHolders(await store.snapshot()).filter(w => !w.archived && w.id !== archived).map(w => w.id));
    await secretRequests.sweep(id => live.has(id)).catch(error => console.warn(`[follow-up] secrets sweep: ${error instanceof Error ? error.message : error}`));
    await publishSecretRows();
  };
  let secretTimer: NodeJS.Timeout | null = null;
  // The row's press for a secret calls Follow-up itself: handled in the worker, never through the daemon, so no other
  // plugin or agent can reach the write (server/secret-requests.ts withSecretWrites).
  const callAlertPlugin = withSecretWrites(callPlugin, secretRequests);
  const alerts = new Alerts(directory, store, callAlertPlugin, Date.now, writeHealth);
  const queue = new MessageQueue(directory, { deliverTo: (target, text, messageId, by, images, from) => gateway.deliverTo(target, text, messageId, by, images, from), arrived: (agentId, messageId, since, marker, whole) => gateway.arrivedMessage(agentId, messageId, since, marker, whole), probe: () => gateway.probe() }, { health: writeHealth, images: { read: ref => imageStore.read(ref), remove: refs => imageStore.remove(refs?.filter(r => !owedKept?.holds(r.id))) } });
  engine.attachQueue(queue);
  // a-stopped-prompt-is-not-a-failed-turn: the message that never ran, as a row with Resend.
  const stoppedPrompts = new StoppedPrompts({
    entries: agentId => withDaemon(async client => (await client.fetchAgentTimeline(agentId, { direction: "tail", limit: 200, projection: "canonical", timeout: 10_000 })).entries as TurnEntry[]),
    keyOf: agentId => gateway.directory.cached(agentId)?.workspaceId ?? `agent:${agentId}`,
    park: item => queue.park(item),
    lost: async (agentId, items) => { await taskUpdates.neverRan(agentId, items); await waitWakes.neverRan(items); },
  });
  // a-full-conversation-is-compacted-never-retried, and a-refused-message-is-told.
  const smartCompactions = () => readSharedJson(join(paseoHome, "plugin-data/smart-session/compactions.json"), raw => raw).catch(() => null);
  const fullConversations = new FullConversations({
    compacting: () => inbox.compactingAgents(), held: (id, turnId, ids) => inbox.compactionHeld(id, turnId, ids),
    settle: async (id, turnId, failed) => inbox.compactionOver(id, turnId, gateway.directory.cached(id)?.provider ?? "", failed),
    entries: agentId => withDaemon(async client => { const page = await client.fetchAgentTimeline(agentId, { direction: "tail", limit: 200, projection: "canonical", timeout: 10_000 }); if (page.error) throw new Error(page.error); return page.entries as RowEntry[]; }),
    smart: smartCompactions, queue,
    agent: agentId => withDaemon(async client => { const a = (await client.fetchAgent(agentId))?.agent; return a ? { status: a.status, turnId: turnIdOf(a.activeTurn), title: a.title ?? null, workspaceId: a.workspaceId ?? null, archived: !!a.archivedAt } : null; }),
  });
  // A message the agent asked for or another agent sent is its own use; a repair, a recovery or a turn-end check
  // alone marks Follow-up's turn (sentTurn). A delivery confirmed late never clears a turn that runs now.
  queue.onSent = (items, to, recovered) => {
    if (!to) return;
    if (!recovered) stoppedPrompts.sent(items, to);
    fullConversations.sent(items);
    const turn = sentTurn(items, { recovered, running: turnsSeen.running(to) });
    if (turn === "own") { if (!recovered) repairTurns.delete(to); void noteInUse(to).catch(() => undefined); }
    else if (turn) repairTurns.add(to);
  };
  checkWatches.attachQueue(queue);
  scheduledTasks.attachQueue(queue);
  taskUpdates.attachQueue(queue);
  waitWakes.attachQueue(queue);
  inbox.attachQueue(queue);
  // Overseer forwards and reports handed to an agent: no record of their own, so the queue item is their status
  // (follow_queue_list). Archived agents cancel, with the reason on the item.
  queue.register("message", {
    async resolve(item) {
      const rows = await gateway.directory.read().catch(() => null);
      if (!rows) return { defer: "Paseo unreachable" };
      const agent = allAgents(rows).find(r => r.agent.id === item.ref.agentId)?.agent;
      if (!agent && gateway.directory.unanswered()) return { defer: "Paseo unreachable" };
      if (!agent || agent.archivedAt) return { cancel: AGENT_ARCHIVED };
      // Invariant 247: a turn-end check never interrupts a running turn, and one a newer turn followed is dropped.
      if (isTurnEndItem(item.id)) {
        const startedAt = turnStartedAt.get(item.ref.agentId!);
        const held = turnEndDelivery({ turnId: item.ref.turnId ?? null, latestTurn: startedTurns.get(item.ref.agentId!) ?? null, running: turnsSeen.running(item.ref.agentId!) || agent.status === "running", startedSince: startedAt !== undefined && startedAt > Date.parse(item.createdAt) });
        if (held) return held;
      }
      const waits = await fullConversations.waits(item);
      if (waits) return { defer: waits };
      return { target: { workspaceId: null, recipients: [item.ref.agentId!] } };
    },
    // No card of its own: one that didn't go out (Failed, or Queued past MESSAGE_STUCK_MS) shows in its workspace's
    // Needs you with Retry and Cancel, and leaves it once sent or cancelled.
    async project(item) {
      // A message from a line settled: whether the Assistant has it now (never awaited: it may wait for this very send).
      if (owedKept && item.messageId && ["sent", "cancelled", "failed"].includes(item.state) && /^(?:slack|telegram|answer|handoff|decisions):/.test(item.messageId)) void owedKept.settled();
      if (isTurnEndItem(item.id) && (item.state === "sent" || item.state === "cancelled")) await turnEnd.settled(item.ref.agentId!, item.text ?? "", item.state === "sent");
      // A More context ask rides the queue under its request id: the send's settle is its delivery, a send that can't
      // happen fails it (context-never-blocks-the-deck: the card comes back either way).
      if (item.messageId?.startsWith("ctx-")) {
        if (item.state === "sent") await contextRequests.delivered(item.messageId, leftAt(item) ?? new Date().toISOString());
        else if (item.state === "cancelled" || item.state === "failed" && item.gone) await contextRequests.fail(item.messageId, item.reason ?? "The ask couldn't reach the agent.");
      }
      // A note from Catch up rides the queue the same way (catch-up-says-what-it-sent): sent, or failed for good.
      if (item.messageId?.startsWith("note-")) {
        if (item.state === "sent") await contextRequests.noteDelivered(item.messageId, item.settledAt ?? new Date().toISOString());
        else if (item.state === "cancelled" || item.state === "failed" && item.gone) await contextRequests.noteFailed(item.messageId, item.reason ?? "The note couldn't reach the agent.");
      }
      const w = (await store.snapshot()).workspaces.find(w => w.id === item.key && w.enable_tracking && !w.archived);
      if (!w) return;
      const has = w.undelivered?.find(m => m.id === item.id);
      const entry = undeliveredEntry(item, Date.now(), gateway.directory.cached(item.ref.agentId!)?.title ?? null, has?.since ?? null, queue.scale);
      if (!entry && !has || entry && has && JSON.stringify(entry) === JSON.stringify(has)) return;
      await store.mutateWorkspace(w.id, x => {
        const rest = (x.undelivered ?? []).filter(m => m.id !== item.id);
        x.undelivered = entry ? [...rest, entry].slice(-20) : rest;
      });
    },
  });
  const messageItem = (agentId: string, text: string, messageId: string, by?: string, images: ImageRef[] = [], from?: string) => {
    const key = gateway.directory.cached(agentId)?.workspaceId ?? `agent:${agentId}`;
    return { id: `message:${agentId}:${messageId}`, kind: "message" as const, key, ref: { agentId }, messageId, text, ...(by ? { by } : {}), ...(from ? { from } : {}), ...(images.length ? { images } : {}), priority: "now" as const, state: "queued" as const };
  };
  /**
   * One of Follow-up's notices to the Assistant (shared/relay.ts), once per key and never in one envelope with the
   * developer's own message. To the live Assistant only: a notice is never a reason to start a new one.
   */
  const noticeToAssistant = async (agentId: string, text: string, key: string) => {
    const item = messageItem(agentId, text, key);
    await queue.enqueueOnce(key, { ...item, ref: { ...item.ref, alone: "1" } });
  };
  /** `asker`: whose chat on Telegram it belongs in, as kept with the request (a-line-answers-the-person-who-asked), looked up here only. */
  const tellAssistant = async (text: string, key: string, asker: () => Promise<string | number | null | undefined>) => {
    // Asked on a line: kept until the Assistant told them, like their own messages there, also while there is none to tell.
    const origin = (await import("./shared/relay")).noticeOrigin(text);
    let chat: string | number | null = null, open = false;
    if (origin?.channel === "telegram") {
      const paired = await telegram.chats();
      open = paired.length > 0;
      if (open) {
        const { askersChat, whoAskedLine } = await import("./server/telegram-people");
        const theirs = chat = askersChat(await asker(), paired);
        text += whoAskedLine(theirs, paired);
      }
    } else if (origin && await gate("slack:run") && existsSync(slackInboundFile)) open = (chat = await (await slackInbound()).dm()) !== null;
    if (origin && open && !key.startsWith("answer-slow:")) {
      const owed = await lineOwed();
      await owed.took({ key, line: origin.channel, chat: chat === null ? null : String(chat), thread: origin.thread ?? null, text, images: [], notice: true });
      if (owed.owns(key)) return; // it went to them without the Assistant, which hears so from there
    }
    const agentId = (await overseer?.state().catch(() => null))?.agentId;
    if (!agentId) throw new Error("No Assistant to tell.");
    await noticeToAssistant(agentId, text, key);
  };
  const enqueueMessage = (agentId: string, text: string, messageId: string, by?: string, images: ImageRef[] = [], from?: string) => { queue.enqueue(messageItem(agentId, text, messageId, by, images, from)); };
  onDaemonReconnect(() => { queue.reconnected(); missedOpens.now(); });
  // One connection try per probe while Paseo is down, on the queue's (harness-scaled) clock.
  daemonReopenGap(REOPEN_GAP_MS * queue.scale);
  // Turn-end checks for a provider without Follow-up's hook (server/turn-end.ts): the hook's checks, as one queued message.
  /**
   * The outside run's line for a provider without the hook (docs/outside-runs.md#what-agents-hear), when it changed
   * since the agent last got it: in its next Follow-up tool result or its turn-end message, whichever comes first. The
   * record is the hook's (hook-state/run-line-<agent>.json), so it is said once whichever path says it.
   */
  async function runLineFor(agentId: string, say: boolean): Promise<string | null> {
    if (!/^[\w-]+$/.test(agentId)) return null;
    const w = agentTrackedWorkspace(await store.snapshot(), agentId);
    const entry = w ? scopes({ workspaces: [w] } as unknown as Parameters<typeof scopes>[0], undefined, Date.now(), x => outsideRuns.file(x.id))[agentId] : undefined;
    const path = join(directory, "hook-state", `run-line-${agentId}.json`);
    const said = await readFile(path, "utf8").then(t => JSON.parse(t) as { line?: string }, () => null);
    const change = agentText.runLineChange(entry?.run, said);
    if (say && (change.record?.line ?? null) !== (said?.line ?? null)) await writeFile(path, JSON.stringify(change.record ?? {}), { mode: 0o600 }).catch(() => undefined);
    return change.text ? agentText.named(change.text, true) : null;
  }
  const turnEnd = new TurnEnd({
    input: async (agentId, _provider, items, startedAt) => {
      const w = agentTrackedWorkspace(await store.snapshot(), agentId);
      if (!w) return null;
      // Only this workspace's scopes (a-nudge-costs-its-workspace), never the whole state's.
      const entry = scopes({ workspaces: [w] } as unknown as Parameters<typeof scopes>[0], undefined, Date.now(), x => outsideRuns.file(x.id))[agentId] ?? null;
      const json = (name: string) => readFile(join(directory, "hook-state", name), "utf8").then(t => JSON.parse(t) as Record<string, unknown>, () => null);
      const synced = await json(`sync-${agentId}.json`);
      const toolsRecord = /^[\w-]+$/.test(agentId) ? await json(`tools-${agentId}.json`) : null;
      const called = await json(`needs-you-${agentId}.json`) as NeedsYouRecord | null;
      const receipt = /^[\w-]+$/.test(w.id) ? await json(`task-nudges-${w.id}.json`) : null;
      const settings = await inboxSettings();
      return {
        entry, receipt: (receipt ?? {}) as never,
        // Invariant 921: only what this session can call now (its record at open, for the role it has now).
        tools: sessionToolsFor(toolsRecord, entry?.role ?? null), unproven: toolsUnproven(toolsRecord),
        syncedAt: synced && synced.workspaceId === w.id && typeof synced.at === "number" ? synced.at : null,
        needsYouAt: typeof called?.at === "number" ? called.at : null,
        nudge: settings.enable_inbox === true && settings.enable_brief_nudge === true && !inbox.pendingPermissions().includes(agentId),
        stillOpen: w.mainAgentId === agentId ? stillOpenAfterReply(repliedOpen.get(agentId), startedAt, w.questions, items, cardHoldsRow(await inbox.brief(agentId))) : [],
      };
    },
    saveReceipt: async (workspaceId, receipt) => { if (/^[\w-]+$/.test(workspaceId)) await writeFile(join(directory, "hook-state", `task-nudges-${workspaceId}.json`), JSON.stringify(receipt), { mode: 0o600 }); },
    send: async (agentId, workspaceId, text, turnId) => {
      const messageId = randomUUID();
      queue.enqueue({ id: turnEndItemId(agentId, turnId, messageId), kind: "message", key: workspaceId, ref: { agentId, ...(turnId ? { turnId } : {}) }, messageId, text, priority: "now", state: "queued" });
    },
    joined: ids => { const { items, recent } = queue.list(); return [...items, ...recent].some(i => isTurnEndItem(i.id) && i.sentIds.some(id => ids.includes(id))); },
    print: async agentId => {
      // The turn's start is recorded before anything is awaited, but the store is read only once this worker holds its lock.
      await ready;
      if (stopped || loadError) return null;
      const w = agentTrackedWorkspace(await store.snapshot(), agentId);
      // Also before a run starts (the file's would-be path), so the turn that starts it is told apart.
      const file = w ? outsideRuns.file(w.id) : null;
      return file ? turnPrint(file, gateway.workspaceCwds.get(w!.id)?.[0] ?? null) : null;
    },
    runLine: (agentId, say) => runLineFor(agentId, say),
    given: async agentId => /^[\w-]+$/.test(agentId) ? (JSON.parse(await readFile(join(directory, "hook-state", `message-${agentId}.json`), "utf8")) as { hash?: string }).hash ?? null : null,
    give: async (agentId, hash) => { if (/^[\w-]+$/.test(agentId)) await writeFileAtomic(join(directory, "hook-state", `message-${agentId}.json`), JSON.stringify({ hash, at: Date.now() }), { mode: 0o600 }); },
    hooksRun: provider => baseProvider(provider) === "codex" ? codexHooks.hooksRun(codexHomeNow) : null,
  });
  /** Whether a reply's recorded answer carries this image (a question's answer, or a brief's). */
  const recordedIn = (out: unknown, id: string) => { const o = out as { question?: Question; answerImages?: ImageRef[] } | null; return [...o?.question?.answer?.images ?? [], ...o?.answerImages ?? []].some(r => r.id === id); };
  /**
   * Stores a field's pasted images, runs the action with their refs, and removes any the action didn't queue (a
   * repeated answer, an ask already open, a refusal): only a queue item keeps an image file.
   */
  const withImages = async <T>(uploads: ImageUpload[] | undefined, run: (refs: ImageRef[]) => Promise<T>, recorded = false): Promise<T> => {
    const refs = await imageStore.save(uploads);
    // An answer's pictures stay for its card once the queue has sent its own copy.
    if (recorded) await imageStore.keep(refs);
    const unqueued = () => { const live = new Set(queue.imageIds()); return refs.filter(r => !live.has(r.id)); };
    try { const out = await run(refs); if (refs.length) { const gone = unqueued(); await imageStore.remove(gone); if (recorded) { await imageStore.drop(gone.filter(r => !recordedIn(out, r.id))); await imageStore.trim(); } } return out; }
    catch (error) { await imageStore.remove(unqueued()); if (recorded) await imageStore.drop(refs); throw error; }
  };
  /**
   * What the bridge and the Stop hook read: is the inbox on, may agents be nudged, who has a prompt showing, and the
   * switches that take a feature from agents (shared/agent-text.mjs featuresOff: enable_cards, enable_chat_questions, enable_summaries).
   */
  const writeBriefState = async () => {
    const values = await agentSwitches();
    const path = join(directory, "brief.json");
    await writeFileAtomic(path, JSON.stringify({ enable_inbox: values.enable_inbox, enable_brief_nudge: values.enable_brief_nudge, enable_cards: values.enable_cards, enable_chat_questions: values.enable_chat_questions, enable_prs: values.enable_prs, enable_issues: values.enable_issues, enable_archive_review: values.enable_archive_review, enable_summaries: values.enable_summaries, enable_dispatch: values.enable_dispatch, enable_compass: values.enable_compass, pending: inbox.pendingPermissions(), at: Date.now() }));
  };
  let inboxError: string | null = null;
  let inboxTimer: ReturnType<typeof setTimeout> | null = null;
  const inboxLoop = async () => {
    await ready;
    if (stopped || loadError) return;
    // Critical memory: the inbox's background reads wait too; hooks still record live events.
    if (!governor.allowsExtras()) { if (!stopped) inboxTimer = setTimeout(() => void inboxLoop(), 15_000); return; }
    try { await writeBriefState().catch(() => undefined); await alerts.prune().catch(() => undefined); await inbox.tick(); await inbox.reconcilePermissions(); await inbox.observeGuard(); await inbox.observeFollowUp(await store.snapshot()); inboxError = null; }
    catch (error) { inboxError = error instanceof Error ? error.message : "The Needs-you inbox couldn't update."; }
    // The Overseer's digest backstop (it is built when its turn starts: agent.turn_started below) and its recreation if it was archived. Never blocks the inbox.
    if (overseer && oneHost()) { await overseer.backstopDigest().catch(() => undefined); await overseer.ensure(api, { periodic: true }).catch(() => undefined); }
    // The ranker's scheduled run (window, cadence, cap and the governor are its own checks). Never awaited: it can take minutes.
    if (ranker && oneHost()) void ranker.tick().then(r => { if (r) jobRuns().ok("ranker"); }, error => jobRuns().fail("ranker", error));
    // The Morning brief's sweep, once a workday at its time (the-brief-has-one-timer: this loop, no timer of its own).
    // Compass off (invariant 242): none of the three runs, so nothing is read and no model is called.
    // The morning round (a-morning-is-one-read): the sweep, the sources check, Compass's read and the daily message's
    // chat read start together, so the agent reader gathers them into one turn; the message is built once they're back.
    const round: Promise<unknown>[] = [];
    if (oneHost() && await gate("compass:read")) {
      if (linearQueue) round.push(linearQueue.tick().then(r => { if (r) jobRuns().ok("morning"); }, error => jobRuns().fail("morning", error)));
      // The brief's sources: the host is asked again once a workday after the sweep time (same loop, same rule).
      if (briefSources) round.push(briefSources.tick().catch(() => undefined));
      // Compass's morning read: once a workday after the sweep time (same loop, same rule). It brings this week's plan too.
      if (compass) round.push(compass.tick().then(r => { if (r) { if (r.ok) jobRuns().ok("compass"); else jobRuns().fail("compass", r.error ?? "A source didn't answer"); } }, error => jobRuns().fail("compass", error)));
    }
    // The day's message: once a workday after the same time, with or without sources (zero sources: no reads, no model).
    if (dailyMessages && oneHost()) void dailyMessages.tick(round).catch(() => undefined);
    // Wake-ups, the Overseer's status and the directory's titles move with this tick; the feeds diff, so a quiet tick
    // pushes nothing.
    feeds.inbox(); feeds.home();
    if (!stopped) inboxTimer = setTimeout(() => void inboxLoop(), 15_000);
  };
  // Hooks run in the background; an inbox failure never blocks the rest of Follow-up.
  const inboxHook = (work: () => Promise<void>) => void (async () => { await ready; if (!stopped && !loadError) { await work(); feeds.inbox(); } })().catch(error => { inboxError = error instanceof Error ? error.message : String(error); });
  // A workspace the engine reopened (Paseo shows it live again) shows its main agent's Needs-you row again (invariant 111).
  engine.reopened = agentIds => { for (const id of agentIds) inboxHook(async () => { await inbox.reopen(id); }); };
  let stopped = false;
  /** Each agent's latest started turn, so a turn end can tell it was already replaced (holdOnTurnEnd). */
  const startedTurns = new Map<string, string>();
  /** Which agents are in a turn, from the turn events (invariant 247: a turn-end check waits for it). */
  const turnsSeen = new TurnsSeen();
  /** When each agent's latest turn started (invariant 247: a turn end Paseo reports without a turn id). */
  const turnStartedAt = new Map<string, number>();
  /** When the last turn that ended began, by agent (server/held-plans.ts arrival). */
  const endedTurnStart = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hookTimer: ReturnType<typeof setInterval> | null = null;
  // Whether this Paseo re-attaches a reloaded worker's tools: read from the worker's own connection as soon as it has one,
  // then with the hooks' heartbeat until it is known. It never opens one (openConnection).
  const toolsReattach = hostVersionAtLeast(TOOLS_REATTACH_SINCE, async () => (openConnection() as ServerInfoClient | null)?.getLastServerInfoMessage?.());
  const askToolsReattach = () => void toolsInstance.ask(toolsReattach).catch(() => undefined);
  onDaemonConnect(askToolsReattach);
  let dueTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * due-by-fact, every 10 minutes: the agent hook's nudge receipts become each task's `nudged` (stale needs two), tasks
   * from before due-by-fact get their re-check date and finished time, and finished tasks over 30 days old leave
   * storage (`maintainTasks`). A workspace with nothing to change is only read, never copied.
   */
  const maintainDue = async () => {
    const now = Date.now();
    const due = new Map<string, NudgeReceipt | null>();
    for (const w of (await store.snapshot()).workspaces) {
      if (!w.enable_tracking || w.archived || !w.obligations.length) continue;
      const raw = /^[\w-]+$/.test(w.id) ? await readFile(join(directory, "hook-state", `task-nudges-${w.id}.json`), "utf8").then(t => JSON.parse(t) as unknown, () => null) : null;
      const receipt = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as NudgeReceipt : null;
      if (maintainTasks(w, now, receipt, false)) due.set(w.id, receipt);
    }
    if (!due.size) return;
    // One mutation for the whole pass: the first pass after an upgrade stamps every workspace's tasks, and one
    // mutateWorkspace each (a copy, a write and a re-derive per workspace) left the scale check's idle worker
    // ~100 MB higher (#283 CI). The draft copies only the workspaces it changes (`find` by id copies nothing).
    await store.mutate(state => { for (const [id, receipt] of due) { const d = state.workspaces.find(w => w.id === id); if (d) maintainTasks(d, now, receipt, true); } }).catch(() => undefined);
  };
  let hooksStarted = false;
  let loadError: string | null = null;
  /**
   * a-new-worker-starts-once-the-old-one-exits: set while the previous worker still holds the lock (Store.lock waits
   * for it). Not an error: RPCs answer with it at once instead of waiting, and the worker starts when the lock frees.
   */
  let waiting: string | null = null, lockHeld = false;
  let hookError: string | null = null;
  /**
   * 1.3.0-beta.2: tracking is invisible. Once, back up state.json, then follow every known workspace with auto-send on.
   * The backup is never overwritten (COPYFILE_EXCL), so a second start can't replace it with migrated state.
   */
  const migrateTracking = async () => {
    if ((await store.snapshot()).migrations?.includes(FOLLOW_EVERY_MIGRATION)) return;
    await copyFile(join(directory, "state.json"), join(directory, "state.before-follow-every.json.bak"), 1).catch(error => { if (!["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; });
    await store.mutate(state => { migrateFollowEvery(state); });
  };
  /**
   * 1.3.0-beta.4: once, back up state.json and move never-sent cancelled batches beyond the newest few per
   * workspace to the archive (see pruneUnsent). Archived first, so nothing is lost if the write fails.
   */
  const pruneHistory = async () => {
    if ((await store.snapshot()).migrations?.includes(PRUNE_MIGRATION)) return;
    await copyFile(join(directory, "state.json"), join(directory, "state.before-prune.json.bak"), 1).catch(error => { if (!["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; });
    const preview = await store.read();
    for (const w of preview.workspaces) await archive(w.id, pruneUnsent(w));
    await store.mutate(state => { for (const w of state.workspaces) pruneUnsent(w); state.migrations = [...state.migrations ?? [], PRUNE_MIGRATION]; });
  };
  /**
   * 1.4.0-beta.25: once, collapse open questions that were asked twice or more (see collapseDuplicateQuestions). The
   * oldest stays open; answered ones are never touched. Backed up first, like the other migrations.
   */
  // -2 (2.7, invariant 280): also every "You replied" card whose linked question is still open; it runs once more on
  // hosts that ran -1.
  const BRIEF_REOPEN_MIGRATION = "reopen-collapsed-briefs-2";
  const dedupeQuestions = async () => {
    if ((await store.snapshot()).migrations?.includes(QUESTION_DEDUPE_MIGRATION)) return;
    await copyFile(join(directory, "state.json"), join(directory, "state.before-question-dedupe.json.bak"), 1).catch(error => { if (!["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; });
    await store.mutate(state => {
      const now = Date.now();
      // Not changed(w): closing a duplicate must not reopen a declared completion.
      for (const w of state.workspaces) if (collapseDuplicateQuestions(w.questions, now).length) w.updatedAt = new Date(now).toISOString();
      state.migrations = [...state.migrations ?? [], QUESTION_DEDUPE_MIGRATION];
    });
  };
  /**
   * 1.4.0-beta.25: once, reopen Needs-you cards that another agent's message (or Follow-up, a continuation, a schedule)
   * collapsed while their questions are still open (Inbox.reopenCollapsed). Questions are the source of truth.
   */
  const reopenBriefs = async () => {
    if ((await store.snapshot()).migrations?.includes(BRIEF_REOPEN_MIGRATION)) return;
    const snapshot = await store.snapshot();
    await inbox.reopenCollapsed(async (agentId, ids) => {
      const w = snapshot.workspaces.find(w => w.mainAgentId === agentId);
      return new Set((w?.questions ?? []).filter(q => ids.includes(q.id) && !q.answer && !q.closed).map(q => q.id));
    }).catch(error => console.warn("[follow-up] reopening collapsed cards failed:", error));
    await store.mutate(state => { state.migrations = [...state.migrations ?? [], BRIEF_REOPEN_MIGRATION]; });
  };
  /**
   * 2.7 (invariant 302, a-pointer-ask-is-its-question): once, an open brief stored before the fold whose ask only points
   * at open questions ("Waiting on your answer to Q30") becomes those questions (Inbox.foldPointers).
   */
  const foldPointers = async () => {
    if ((await store.snapshot()).migrations?.includes(POINTER_FOLD_MIGRATION)) return;
    const snapshot = await store.snapshot();
    await inbox.foldPointers((agentId, workspaceId) => (snapshot.workspaces.find(w => w.id === workspaceId) ?? snapshot.workspaces.find(w => w.mainAgentId === agentId))?.questions)
      .catch(error => console.warn("[follow-up] folding pointer cards failed:", error));
    await store.mutate(state => { state.migrations = [...state.migrations ?? [], POINTER_FOLD_MIGRATION]; });
  };
  /**
   * 2.7 (invariant 292, a-draft-is-not-an-answer): once, an answer stored only as copied or put in the agent's message
   * box was a draft, never sent: it is dropped and its question reads open again (outside asks' records too).
   */
  const UNSENT_ANSWERS_MIGRATION = "drop-unsent-answers";
  const dropUnsent = async () => {
    if ((await store.snapshot()).migrations?.includes(UNSENT_ANSWERS_MIGRATION)) return;
    await store.mutate(state => {
      for (const w of state.workspaces) {
        dropUnsentAnswers(w);
        const kept = w.outsideAnswers?.filter(a => !["copied", "in-chat"].includes(a.answer.delivery.state));
        if (w.outsideAnswers && kept && kept.length !== w.outsideAnswers.length) w.outsideAnswers = kept.length ? kept : undefined;
      }
      state.migrations = [...state.migrations ?? [], UNSENT_ANSWERS_MIGRATION];
    });
  };
  /** 1.3.0-beta.3: back up once before the active-scope migration (applied by the engine after its first discovery). */
  const backupActiveScope = async () => {
    if ((await store.snapshot()).migrations?.includes(ACTIVE_SCOPE_MIGRATION)) return;
    await copyFile(join(directory, "state.json"), join(directory, "state.before-active-scope.json.bak"), 1).catch(error => { if (!["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; });
  };
  const ready = (async () => {
    // Which host runs the one-host jobs is known during the wait too; the lock reads it anew.
    await fleet.load();
    // The store releases its own claim (invariant 380); stop never reads a release start-up may not have handed back yet.
    await store.lock({ onWait: pid => { waiting = `Waiting for the previous Follow-up worker to exit${pid ? ` (pid ${pid})` : ""}.`; } });
    waiting = null; lockHeld = true; toolsInstance.hold();
    // Getting started: fresh or existing is decided from what's on disk before anything below writes state.
    await onboarding.init().catch(() => undefined);
    // The GitHub request counts, and the job register (server/job-runs.ts: each loop reports to it where it already
    // starts, finishes and fails). Added to what was counted since this worker started.
    await Promise.allSettled([githubUsage().attach(directory), jobRuns().attach(directory)]);
    // Before anything ticks: which repositories are No review (agentMerges), so the first tick after a restart is already quiet.
    await prWorkflow.read();
    // And whose repositories are the developer's own (the default's "No review in your own repos"): gh's local
    // account list, waited for briefly so a hanging gh never holds the start.
    await prWorkflow.refreshLogins(3_000);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(bridge, withRuntimePrelude(mcpSource), { mode: 0o600 });
    // 1.4.0-beta.2: tools are per agent now; drop the old user-scope registrations that spawned mcp.mjs in every session.
    void removeGlobalRegistrations().then(results => { const removed = results.filter(r => r.status === "removed").map(r => r.path); if (removed.length) console.warn(`[follow-up] removed the global follow-up MCP registration from ${removed.length} file(s); backups end in .follow-up-unregister.bak`); });
    // Which facts go to waiting tasks' own agents, before the first message is planned (a-waiting-task-wakes-its-own-agent).
    await waitWakes.load().catch(() => undefined);
    governor.start();
    // start-up-commits-once: the one-time migrations commit together (Store.batch), so state.json is scheduled and
    // onChanged runs once for all of them, not once each. 2026-12-06/07: each new migration added a whole commit to an
    // upgrade's start (and every cold start of test:scale's seed), +5 MB on CI's judged peak.
    await store.batch(async () => {
      await linked.backfill();
      await engine.recover();
      await migrateTracking();
      await dedupeQuestions();
      await dropUnsent();
      await reopenBriefs();
      await foldPointers();
      await backupActiveScope();
      // Reviewers: the one-time seed from earlier requests, before history is pruned. An unreadable reviewers.json only affects Add reviewers.
      await reviewerStore.migrate(await store.snapshot()).catch(() => undefined);
      // PR workflow: the one-time /fix-pr seed, then resolve every known repository (filesystem checks only, never gt).
      await prWorkflow.migrate().catch(() => undefined);
      await prWorkflow.warm(knownRepos(await store.snapshot())).catch(() => undefined);
      await pruneHistory();
    });
    await store.onChanged(await store.snapshot()).catch(() => undefined);
    hooksStarted = true;
    await agentHooks.start().catch(() => { hookError = "Automatic sidebar instructions could not be registered for every provider. Check Claude/Codex hook settings; following still works."; });
    hookTimer = setInterval(() => { void agentHooks.heartbeat().catch(() => {}); askToolsReattach(); }, 30_000);
    await maintainDue().catch(() => undefined);
    dueTimer = setInterval(() => void maintainDue().catch(() => undefined), 10 * 60_000);
    await writeBriefState().catch(() => undefined);
    // The message queue: answers recorded before a reload (or before the upgrade from 2.0's per-answer senders) join it,
    // a send a reload cut off is read back from the agent's chat before it goes again, and everything due goes now.
    await queue.load();
    await engine.adoptAnswers().catch(error => console.warn(`[follow-up] couldn't move answers onto the queue: ${error instanceof Error ? error.message : String(error)}`));
    await engine.adoptBatches().catch(error => console.warn(`[follow-up] couldn't move batches onto the queue: ${error instanceof Error ? error.message : String(error)}`));
    await inbox.adoptOutbox().catch(error => console.warn(`[follow-up] couldn't move the answer outbox onto the queue: ${error instanceof Error ? error.message : String(error)}`));
    // start-up-collects-before-the-first-tick: the state is loaded and the one-time migrations are committed, so collect
    // what loading them left before the first tick allocates on top. Without it, whether V8 began marking during the
    // load was chance: in CI's capped young generation start-up's promotions land at V8's first old-space limit, and a
    // start that marked peaked ~12 MB under one that didn't (two cold-start groups, 231-240 against 243-255, since
    // 2026-12-16). After one collection the limit follows the live heap, so every start takes the same path; the users'
    // uncapped start peaked ~60 MB lower too (325-337 to 264-274, scale-probe 50086757788). One ~40 ms pause, once.
    compactHeap();
    queue.start();
    void fullConversations.look();
    // An ask still open from before a restart is re-derived from the queue's record and the cached agent list: nothing
    // is woken, and nothing waits on it (context-never-blocks-the-deck).
    void (async () => {
      const rows = await gateway.directory.read().catch(() => null);
      const status = new Map((rows ? allAgents(rows) : []).map(({ agent }) => [agent.id, agent.status]));
      await answersChanged().catch(() => undefined); // first: what is open now is known before any of it settles
      await contextRequests.reconcile(r => {
        const item = queue.get(`message:${r.askedOf}:${r.id}`);
        return { sent: item?.state === "sent" ? leftAt(item) : null, failed: item?.state === "cancelled" || item?.state === "failed" && item.gone ? item.reason ?? "The ask couldn't reach the agent." : null,
          idle: rows && (status.has(r.askedOf!) || !gateway.directory.unanswered()) ? status.get(r.askedOf!) !== "running" && !turnsSeen.open(r.askedOf!) : false };
      });
    })().catch(error => console.warn(`[follow-up] couldn't re-check open context asks: ${error instanceof Error ? error.message : String(error)}`));
  })().catch(() => { loadError = "Follow-up could not start. Check its saved state and worker lock."; });
  for (const file of [store, contextRequests.persist, reviewerStore.persist, agentSettings.persist, prWorkflow.persist, inbox.store.persist, deviceZone.persist]) file.health = writeHealth;
  /**
   * Follows the workspace of an agent that opens, when it is followed by default. `asOpened`, the state at an open that
   * couldn't be read (a-missed-open-is-followed-later), means this comes later: only what would have been followed then
   * and still would be, and nothing already followed, archived or handed to another agent meanwhile. It answers false
   * while Paseo doesn't list the workspace or its agent, and rejects when a read or write fails.
   */
  const followOpened = async (opening: OpeningAgent, asOpened?: Awaited<ReturnType<typeof store.snapshot>>): Promise<boolean> => {
    const id = opening.workspaceId, saved = await store.snapshot();
    if (asOpened && saved.workspaces.some(w => w.id === id && (w.archived || w.enable_tracking || w.mainAgentId !== opening.id))) return true;
    for (const state of asOpened ? [asOpened, saved] : [saved]) {
      const project = await gateway.projectForWorkspace(state, id);
      if (!project && asOpened) return false;
      if (!project?.enable_default_tracking || optedOut(state, id)) return true;
    }
    const rows = await gateway.discover(saved, id, undefined, asOpened ? undefined : opening);
    if (asOpened && !rows.length) return false;
    await store.mutate(state => applyDiscovery(state, rows.filter(row => followsByDefault(state, row)), Date.now()));
    return true;
  };
  const missedOpens = new MissedOpens(sharedConnect.heldFor);
  const requireReady = async () => { if (waiting) throw new Error(waiting); await ready; if (loadError || stopped) throw new Error(loadError ?? "Follow-up is stopping"); };
  // 1.4.0-beta.2: Follow-up's tools per agent: natively through Paseo's MCP when the host serves plugin tools,
  // otherwise the stdio bridge for this launch only. FOLLOW_UP_TOOLS tells the hooks which names the agent has.
  let configCache: { mtimeMs: number; value: unknown } | null = null;
  const paseoConfig = async () => {
    try {
      const path = join(paseoHome, "config.json"); const { mtimeMs } = await stat(path);
      if (configCache?.mtimeMs !== mtimeMs) {
        configCache = { mtimeMs, value: JSON.parse(await readFile(path, "utf8")) };
        // provider-kind-from-extends: a custom provider is the built-in one its `extends` chain reaches, for every check.
        setProviderKinds(providerKinds(configCache.value as Parameters<typeof providerKinds>[0], process.env));
      }
      return configCache.value as Parameters<typeof nativeToolsAvailable>[1];
    } catch { return null; }
  };
  // Every agent Follow-up starts asks for its permissions here (shared/launch-mode.ts): what Paseo's catalog says the
  // provider's modes are, and what its config says about Auto Accept. Read only when an agent is about to start.
  const helperLaunch: HelperLaunch = async (provider, mode, kind) => {
    const id = provider.split("/")[0]!;
    const config = await paseoConfig(); // first: it says what a custom provider extends
    if (picksOwnMode(id)) return launchConfig(id, mode, { modes: null }, kind);
    const entry = (await providerCatalog.read().catch(() => null))?.providers.find(p => p.id === id);
    return launchConfig(id, mode, { modes: entry?.modes ?? null, defaultMode: entry?.defaultMode, autoAccept: configuredAutoAccept(config, id), configUnread: !config }, kind);
  };
  gateway.launch = helperLaunch;
  // Read once at start, so the turn-end checks and jobs know custom providers before any session opens.
  void paseoConfig();
  // Wait for background jobs (folded in from paseo-wait): native tools for interactive Claude sessions.
  // Paseo 0.16 runs background jobs itself (features.agentBackgroundWork): Wait retires there (docs/wait.md).
  const hostBackgroundWork = hostFeature("agentBackgroundWork", () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  // Paseo 0.16 background agents (features.backgroundAgents): the recovery agent is created background (plan #8).
  // Paseo's features.workspaceMultiplicity: more than one workspace on one folder, which a report's new (directory) workspace needs.
  const hostMultiplicity = hostFeature("workspaceMultiplicity", () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  gateway.backgroundAgents = hostFeature("backgroundAgents", () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  // Paseo 0.17.1+: the client draws Done as a sidebar row badge, so the engine writes no Done label (docs/workspaces.md).
  gateway.rowBadges = hostAtLeast(ROW_BADGES_SINCE, () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  const wait = new Wait(join(directory, "wait"), { enabled: () => gate("wait:run"), config: async () => await paseoConfig() as WaitPaseoConfig | null, hostBackgroundWork, legacyDirectory: existsSync(dataDirs(paseoHome).legacy) ? join(dataDirs(paseoHome).legacy, "wait") : null });
  const currentWait = async () => waitStatus(await gate("wait:run"), await paseoConfig() as WaitPaseoConfig | null, await hostBackgroundWork());
  /**
   * a-task-s-agent-updates-its-task: an agent's owner chain read from the directory the worker holds, so nothing wakes
   * (`ownerChain` cuts it below the first root agent). Only the root check asks Paseo for a parent the directory doesn't
   * list, once per directory read (`parentAgent`): not listed isn't "on another host". `self` is an opening agent the directory may not
   * list yet; `roles` the tracked workspaces' root agents (scopes).
   */
  const cachedChain = (agentId: string, roles: Record<string, unknown>, self?: { workspaceId: string | null; labels: Record<string, string> }): Promise<string[]> => {
    const find = async (id: string) => gateway.directory.cached(id) as WorkspaceAgent | undefined;
    const lookup: ChainLookup = async id => {
      const a = id === agentId && self ? { id, workspaceId: self.workspaceId, labels: self.labels } : await find(id);
      if (!a) return null;
      return { parent: a.labels?.["paseo.parent-agent-id"] ?? null, root: !!roles[id] || await isWorkspaceRoot({ ...a, labels: a.labels ?? {} }, id => gateway.parentAgent(id)) };
    };
    return ownerChain(agentId, lookup);
  };
  // a-task-s-agent-updates-its-task: linked, or an agent of its owner chain works on an open task. A new agent whose
  // brief wasn't readable at its turn's start is linked here (nothing is read once it is known).
  const live = async (agentId: string): Promise<Live> => { await taskLinks.firstTurn(agentId).catch(() => undefined); const display = await agentSwitches(); const state = await store.snapshot(); const roles = scopes(state); return { role: roles[agentId]?.role ?? null, inbox: display.enable_inbox, off: agentText.featuresOff(display), linked: (!!openLink(state, agentId) || (!roles[agentId] && ownsOpenTask(state, await cachedChain(agentId, roles)))) && await gate("task-links:tools") }; };
  const invoke: Invoke = async (method, input) => {
    const handler = handlers.get(method); if (!handler) throw new Error(`Unknown Follow-up method ${method}.`);
    // Native agent tools run as an agent's request (invariant 439).
    return agentWrite(() => withGithub({ priority: "agent" }, async () => handler.run(await handler.input.parseAsync(input), { paseo: api })));
  };
  // Set once promptDeps exists (below); tools call it only after the worker started.
  let changedLead: ((agentId: string) => Promise<string | null>) | undefined;
  /** Invariant 921: what each role can call in this session, recorded at open for every turn-end check (server/session-tools.ts). */
  const recordSessionTools = async (agentId: string, record: ReturnType<typeof sessionToolsRecord>) => {
    if (/^[\w-]+$/.test(agentId)) await writeFileAtomic(join(directory, sessionToolsPath(agentId)), JSON.stringify(record), { mode: 0o600 }).catch(() => undefined);
  };
  /** Invariant 1378: agents whose session called none of its Follow-up tools yet; the first call takes `proven: false` off its record. */
  const unproven = new Set<string>();
  const prove = async (agentId: string) => {
    if (!unproven.delete(agentId)) return;
    const { proven: _, ...record } = await readFile(join(directory, sessionToolsPath(agentId)), "utf8").then(t => JSON.parse(t) as SessionToolsRecord, () => ({ byRole: null }) as never);
    if (record.byRole) await recordSessionTools(agentId, record);
  };
  /** `promotable`: a root agent that isn't main at open while the inbox is on; it gets needs_you attached for a promotion (openFlags). */
  const withTools = async <R extends Parameters<typeof withSessionMcp>[0]>(launch: R, recovery: boolean, brief: string | null, root: boolean, overseer = false, linked = false, promotable = false): Promise<R> => {
    // a-user-level-file-is-shared-by-every-daemon: the provider hooks in the user's settings run for every daemon's
    // agents; this stamp tells this worker's hook which agents are its own (server/agent-hook.mjs ownAgent).
    const request = { ...launch, env: { ...launch.env, FOLLOW_UP_DATA_DIR: directory, ...NO_SESSION } } as R;
    // FOLLOW_UP_TOOL_PROVIDERS / FOLLOW_UP_FORCE_STDIO exist for the isolated harness (scripts/check-native-tools.mjs).
    // Every provider gets the tools (an-agent-on-any-provider-gets-follow-up): Paseo serves them through its agent MCP to
    // any provider that takes MCP servers. FOLLOW_UP_TOOL_PROVIDERS narrows it for the isolated harness only.
    const providers = process.env.FOLLOW_UP_TOOL_PROVIDERS ? process.env.FOLLOW_UP_TOOL_PROVIDERS.split(",") : null;
    if (request.purpose !== "interactive" || (providers && !providers.includes(request.provider)) || request.labels["plugin-tools/enabled"] === "false") return request;
    const delivery = toolDelivery(request, await paseoConfig());
    // an-explicit-off-is-respected: the developer turned Paseo's tools off for this host or provider, so Follow-up offers
    // none (no native tools, no stdio bridge); the agent's line and Settings say why (FOLLOW_UP_TOOLS=off).
    if (delivery === "off") return { ...request, env: { ...request.env, FOLLOW_UP_TOOLS: "off", FOLLOW_UP_PROVIDER: baseProvider(request.provider) } };
    if (process.env.FOLLOW_UP_FORCE_STDIO !== "1" && delivery === "native") {
      toolTransport = "native (Paseo's agent MCP)";
      const flags: SessionFlags = { ...openFlags({ recovery, root, overseer, inbox: promotable, mainBrief: !!brief, off: agentText.featuresOff(await agentSwitches()) }), ...(linked ? { linked: true } : {}) };
      const env = { ...request.env, FOLLOW_UP_TOOLS: "native", FOLLOW_UP_PROVIDER: baseProvider(request.provider), ...(flags.root ? { FOLLOW_UP_ROOT: "1" } : {}), ...(flags.overseer ? { FOLLOW_UP_OVERSEER: "1" } : {}) };
      if (/^[\w-]+$/.test(request.agentId)) {
        const file = join(directory, "hook-state", `native-${request.agentId}.json`);
        if (await openedWithOldNames(file)) flags.renamed = true;
        await writeFile(file, JSON.stringify(nativeRecord(toolsInstance.id, !!flags.renamed)), { mode: 0o600 }).catch(() => undefined);
      }
      if (request.env.FOLLOW_UP_CLI) unproven.add(request.agentId); else unproven.delete(request.agentId);
      await recordSessionTools(request.agentId, { ...sessionToolsRecord(flags, true, blockedTools(openCapabilities(request), attachableTools(flags).map(t => PREFIX + t[0]))), ...(request.env.FOLLOW_UP_CLI ? { proven: false as const } : {}) });
      return { ...request, env, tools: [...request.tools, ...nativeTools(flags, async id => { await prove(id); return live(id); }, invoke, workflowSummary([...knownRepos(await store.snapshot())].map(r => prWorkflow.agentMode(r))), agentId => changedLead?.(agentId) ?? Promise.resolve(null))] };
    }
    // A linked agent's tools are native only (a-hand-off-carries-its-task): without Paseo's agent MCP it gets none.
    if (linked) return launch;
    // The bridge lists per call, but needs_you only with FOLLOW_UP_BRIEF, fixed at launch (server/mcp.mjs briefEnabled).
    await recordSessionTools(request.agentId, sessionToolsRecord(openFlags({ recovery, root, overseer, inbox: false, mainBrief: !!brief, off: agentText.featuresOff(await agentSwitches()) }), false));
    return withSessionMcp({ ...request, env: { ...request.env, FOLLOW_UP_TOOLS: "stdio", FOLLOW_UP_PROVIDER: baseProvider(request.provider) } }, directory, clientEntry(), paseoHome, recovery, process.env, brief, root, overseer, providers) as R;
  };
  let compacted = false; let memoryWatch: { stop(): void } | null = null;
  const loop = async () => {
    await ready;
    if (stopped || loadError) return;
    if (engine.paused()) jobRuns().hold("pr-check", "memory", Date.now() + TICK_MS);
    if (!engine.paused()) await queueReads.tick().catch(() => undefined);
    await jobRuns().track("pr-check", () => engine.tick({ background: true }), () => Date.now() + TICK_MS).catch(() => undefined);
    feeds.workspaces();
    // Due PR-stats syncs ride this loop (no timer of their own) and are never awaited here.
    if (oneHost()) prStats.tick();
    // Startup is done once the first tick is: release what it grew, then return what each later burst grows
    // (memory-returns-after-a-burst, server/memory.ts) and report the worker's memory in heartbeat.json.
    if (!compacted) { compacted = true; compactHeap(); if (!stopped) memoryWatch = watchMemory({ heartbeatFile: join(directory, "heartbeat.json") }); }
    // gitlab-host-check-is-lazy: hosts met during start-up are asked whether they are a GitLab only now (server/gitlab-hosts.ts).
    gitlabHosts.start();
    if (!stopped) timer = setTimeout(() => void loop(), TICK_MS);
  };
  void loop();
  // works-without-github: learn whether GitHub is on once the worker is up, so GitHub actions answer from a known state.
  void (async () => { await ready; if (!stopped && !loadError) void githubSetup().current().catch(() => undefined); })();
  void (async () => { await ready; if (stopped || loadError) return; void inbox.refreshDirectory().catch(() => undefined).then(async () => {
    // Invariant 921: a gone agent's session records (native-, tools-<agent>.json) are swept once per worker start, from the directory read just made.
    const rows = await gateway.directory.read().catch(() => null);
    await sweepSessionFiles(join(directory, "hook-state"), rows && !gateway.directory.unanswered() ? new Set(allAgents(rows).filter(r => !r.agent.archivedAt).map(r => r.agent.id)) : null).catch(() => undefined);
  }); if (governor.allowsExtras()) void usage.refresh(); await inbox.start().catch(error => { inboxError = error instanceof Error ? error.message : String(error); }); void inboxLoop(); })();
  const changed = (w: Workspace) => { w.completion = null; w.declaration = null; w.updatedAt = new Date().toISOString(); };

  /**
   * Archived is Paseo's state, never a latch (invariant 111, shared/reopen.ts): a main agent calling a tool from a
   * workspace Follow-up reads as archived reopens it when Paseo shows it live (the agent itself unarchived: a prompt
   * did it). True when the workspace is (now) followed; false when Paseo still has it archived.
   */
  const reopenForCaller = async (agent: { id: string; workspaceId?: string | null; archivedAt?: string | null }): Promise<boolean> => {
    gateway.directory.heardOf(agent.workspaceId);
    const record = (await store.snapshot()).workspaces.find(w => w.id === agent.workspaceId);
    if (!record?.archived || !record.enable_tracking || record.mainAgentId !== agent.id) return !record?.archived;
    const rows = await gateway.directory.read().catch(() => null);
    if (!paseoShowsLive(record.id, followedRow(rows, record.id), agent)) return false;
    await store.mutateWorkspace(record.id, w => { if (w.archived) { w.archived = false; w.updatedAt = new Date().toISOString(); } });
    await inbox.reopen(agent.id).catch(() => false);
    feeds.inbox();
    void engine.nudge(record.id);
    return true;
  };
  const callerWorkspaceId = async (agentId: string, paseo: LastingApi, allowHandoff = true) => {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent?.workspaceId) throw new Error(`Cannot locate the caller's workspace: expected agent in a recorded workspace, received agent ${agentId}.`);
    await reopenForCaller(agent);
    const record = (await store.snapshot()).workspaces.find(w => w.id === agent.workspaceId);
    if (record?.contributorAgentIds?.includes(agentId) && !record.batches.some(b => b.recipientAgentId === agentId && !b.settledAt && b.tasks.every(t => t.kind === "inventory")) && (!await isWorkspaceRoot(agent, async id => (await paseo.agents.ref(id).refresh())?.agent) || isRecovery(agent.labels))) throw new Error("PR registration requires an available root agent in this tracked workspace.");
    if (allowHandoff) {
      const w = (await store.snapshot()).workspaces.find(w => w.id === agent.workspaceId);
      if (w && w.mainAgentId !== agentId && !w.batches.some(b => b.recipientAgentId === agentId)) {
        const handoff = await gateway.handoff(w, agentId);
        if (handoff) {
          await store.mutate(state => {
            const record = findWorkspace(state, w.id);
            const b = record.batches.find(b => b.id === handoff.batchId)!;
            if (b.recipientAgentId !== handoff.fromAgentId || b.settledAt || !["sending", "sent", "uncertain", "blocked"].includes(b.state)) throw new Error("Recovery assignment changed; read workspace_status again.");
            const at = new Date().toISOString();
            b.recoveryHandoffs.push({ fromAgentId: handoff.fromAgentId, toAgentId: agentId, at });
            b.recipientAgentId = agentId; b.activityAt = at;
            record.contributorAgentIds = record.contributorAgentIds?.filter(id => id !== agentId);
            if (b.state === "blocked") { b.state = "sent"; b.result = "Recovery continued in the replacement agent; prior inventory and evidence are preserved."; }
            if (record.hold === "Recovery stopped or failed. Check the recovery agent before retrying." || record.hold === "Recovery acknowledgment was refused. Check the identity error on this batch.") record.hold = null;
          });
          await gateway.markRecovery(agentId, handoff.batchId);
        }
      }
    }
    return agent.workspaceId;
  };

  /**
   * The caller of register_pr or update_obligation when it isn't one of a workspace's root agents (main, contributor,
   * recovery), while Hand-offs link their task is on: the state and its owner chain (`ownerChain`, cut below the first
   * root agent). Null takes the usual path, where the root guard applies.
   */
  const nonRootCaller = async (agentId: string, paseo: LastingApi): Promise<{ state: State; owners: string[]; workspaceId: string | null } | null> => {
    const state = await store.snapshot();
    const roles = scopes(state);
    if (roles[agentId] || !await gate("task-links:tools")) return null;
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent || agent.archivedAt) return null;
    const find = async (id: string) => (await paseo.agents.ref(id).refresh().catch(() => null))?.agent;
    if (agent.workspaceId && await isWorkspaceRoot(agent, find)) return null;
    const lookup: ChainLookup = async id => {
      const a = id === agentId ? agent : await find(id);
      if (!a) return null;
      return { parent: a.labels?.["paseo.parent-agent-id"] ?? null, root: id !== agentId && (!!roles[id] || await isWorkspaceRoot(a, find)) };
    };
    return { state, owners: await ownerChain(agentId, lookup), workspaceId: agent.workspaceId ?? null };
  };
  /**
   * a-task-s-agent-updates-its-task: update_obligation's caller when it writes a task as a non-root agent, through its
   * link or as the task's working agent or one of that agent's descendants (`ownerChain` cut below the first root
   * agent, `writerTask`); null takes the usual path, where the root guard applies. A root agent always takes the usual
   * path. A non-root agent whose id names an open task it may not write (a root agent's) is refused with the call that
   * works (`writerRefusal`). Re-checked inside the write (`taskWorkspace`).
   */
  type TaskCall = TaskRef & { via: WriteVia; owners: string[] };
  const taskCaller = async (agentId: string, id: string | undefined, paseo: LastingApi): Promise<TaskCall | null> => {
    const caller = await nonRootCaller(agentId, paseo);
    if (!caller) return null;
    const { state, owners } = caller;
    const ref = writerTask(state, agentId, owners, id);
    if (ref) return { ...ref, owners };
    const refusal = id ? writerRefusal(state, agentId, owners, id) : null;
    if (refusal) throw new Error(refusal);
    return null;
  };
  /** The task's workspace inside a write: still tracked, the task still open and still the caller's, or the call is refused. */
  const taskWorkspace = (state: State, agentId: string, call: TaskCall): Workspace => {
    const now = writerTask(state, agentId, call.owners, call.taskId);
    if (!now || now.taskId !== call.taskId) throw new Error("The task you were updating is no longer open or no longer yours; report to the agent that started you.");
    return findWorkspace(state, call.workspaceId);
  };
  /**
   * a-task-s-agent-updates-its-task: register_pr writes the workspace of the caller's own task (`registerTasks`), never
   * a PR another task has (`prRefusal`); asked again inside the write, since either may have changed.
   */
  const registerWorkspace = (state: State, agentId: string, caller: { owners: string[]; workspaceId: string | null }, key: string): Workspace => {
    const call = registerTasks(state, agentId, caller.owners, key, caller.workspaceId);
    if (!call) throw new Error("The task you were registering a PR for is no longer open or no longer yours; report to the agent that started you.");
    const refused = prRefusal(state, agentId, caller.owners, call, key);
    if (refused) throw new Error(refused);
    return findWorkspace(state, call.workspaceId);
  };
  handle(rpc.projectSettingsRpc, async () => { await requireReady(); return { projects: await gateway.projects(await store.snapshot()) }; });
  handle(rpc.setProjectTrackingRpc, async ({ projectId, enable_default_tracking }) => {
    await requireReady();
    const projects = await gateway.projects(await store.snapshot());
    if (!projects.some(p => p.id === projectId)) throw new Error("This project is no longer available. Refresh settings.");
    await store.mutate(state => { state.projectDefaults ??= {}; state.projectDefaults[projectId] = enable_default_tracking; });
    void engine.nudge();
    return { projects: await gateway.projects(await store.snapshot()) };
  });
  const followSettings = async () => {
    const state = await store.snapshot();
    return { enable_follow_every: followsEvery(state), enable_auto_sends_default: autoSendsByDefault(state), activeWindowDays: state.activeWindowDays ?? DEFAULT_ACTIVE_WINDOW_DAYS, maxAutoSends: state.maxAutoSends ?? DEFAULT_MAX_AUTO_SENDS, archive_review: state.archive_review ?? null, review_blocked: await archiveReview.blocked().then(why => why && `${why}.`, () => null),
      workspaces: state.workspaces.filter(w => !w.archived).map(w => ({ id: w.id, title: w.title, enable_tracking: w.enable_tracking, enable_auto_sends: w.enable_auto_sends, optedOut: optedOut(state, w.id), dormant: !!w.dormant, parked: !!state.autoSendsParked?.includes(w.id) }))
        .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)) };
  };
  handle(rpc.followSettingsRpc, async () => { await requireReady(); return followSettings(); });
  handle(rpc.setFollowSettingsRpc, async ({ enable_follow_every, enable_auto_sends_default, activeWindowDays, maxAutoSends, archive_review, workspace, workspaces }) => {
    await requireReady();
    // One write for one workspace's exception or several (`workspaces`, Settings' "Change N followed").
    const changes = oneChangePerWorkspace([...workspace ? [workspace] : [], ...workspaces ?? []]);
    let follows: { workspaceId: string; choice: number }[] = [];
    await store.mutate(state => {
      if (activeWindowDays !== undefined) state.activeWindowDays = activeWindowDays;
      if (maxAutoSends !== undefined) state.maxAutoSends = maxAutoSends;
      if (archive_review === null) delete state.archive_review; else if (archive_review) state.archive_review = archive_review;
      if (enable_follow_every !== undefined) state.enable_follow_every = enable_follow_every;
      if (enable_auto_sends_default !== undefined) state.enable_auto_sends_default = enable_auto_sends_default;
      // Follow on starts tracking here, with its default Auto-send, so the reply holds the choice (server/follow-choices.ts).
      follows = applyFollowChoices(state, changes, Date.now(), id => engine.chooseFollow(id));
    });
    // Discovery fills in the rest after the reply, one workspace after another: a batch of N never holds the reply on N
    // discoveries, and an activation a newer choice superseded stands down (engine.activate `choice`).
    if (follows.length) void (async () => {
      for (const { workspaceId, choice } of follows) await engine.activate(workspaceId, { choice }).catch(e => { if (!(e instanceof Error && e.message === FOLLOW_TURNED_OFF)) console.warn(`[follow-up] activating ${workspaceId} after the reply failed: ${e instanceof Error ? e.message : String(e)}`); });
    })();
    if (archive_review !== undefined) { await archiveReview.settingChanged(); await writeBriefState().catch(() => undefined); }
    if (changes.length === 1) void engine.nudge(changes[0]!.workspaceId); else void engine.nudge(undefined);
    return followSettings();
  });
  // The agents tree's lines (sources 1-5): the store and the transcript tail on disk, stat-cached (server/agent-tree-lines.ts).
  const treeLines = lineReader({ record: agentRecords.known, loadedTail: id => inboxDirectory.tail(id, 20), workspaces: async () => (await store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived) });
  // The peek of an agent that isn't loaded (shared/turn.ts): its transcript on disk, never its timeline (invariant 1).
  handle(rpc.fullConversationRpc, async ({ agentId }) => { await requireReady(); return { card: await inbox.showsCard(agentId), compactIds: fullConversations.compactIds(agentId) }; });
  handle(rpc.agentTurnRpc, async ({ agentId, turns }) => { const read = await transcriptTurn(await agentRecords.one(agentId), undefined, turns); return { turn: read?.turn ?? null, at: read?.at ?? null }; });
  // The reply box's `/` list (server/agent-commands.ts): asked of Paseo only while the agent is loaded, since its
  // list_commands loads an unloaded agent to answer (invariant 1); otherwise the last list it gave.
  const agentCommands = new AgentCommands({
    store: new CommandsStore(directory),
    loaded: async id => {
      const a = await gateway.directory.find(id);
      if (!a || a.archivedAt) return false;
      return withDaemon(async client => !!await gateway.directory.confirmLoaded(client, a));
    },
    list: id => withDaemon(async client => {
      if (!client.listCommands) throw new Error("This Paseo can't list an agent's commands");
      return client.listCommands({ agentId: id });
    }),
  });
  handle(rpc.agentCommandsRpc, ({ agentId, fresh }) => agentCommands.answer(agentId, { fresh }));
  // Other plugins' asks (docs/needs-you.md#other-plugins): another plugin's server replaces its set; the row's button and
  // alert_action run its action; agents read every live item.
  // Dictation in Follow-up's boxes through the paseo-dictation plugin's local engine (invariant 482): the app records,
  // the worker relays each part to that plugin's socket. No mic unless the check says "ok".
  const engineLink = new EngineLink(engineSocketPath(paseoHome));
  handle(rpc.dictationCheckRpc, ({}) => engineLink.check());
  handle(rpc.dictationRpc, input => relayDictation(engineLink, input));
  // "follow-up" is Follow-up's own rows (secret requests): another plugin can't send or replace them.
  handle(rpc.attentionSetRpc, async input => { await requireReady(); if (input.source === SECRET_SOURCE) throw new Error("The source \"follow-up\" is Follow-up's own; send your plugin's id."); return alerts.set(input); });
  // open-tasks-survive-compaction: Smart Session's post-compaction note and request_compaction reply (another plugin's
  // server, the kit's callPlugin). Read-only; the pending turns only while "Ask for a task when a request has none" is on
  // and out of its dry run (turnsGoOut), read fresh so a just-changed setting counts.
  handle(agentOpenWorkRpc, async ({ agentId }) => {
    await requireReady();
    const live = turnsGoOut(dispositionsOn, await agentSettings.turnDispositionSettings().then(s => s.dryRun, () => true));
    const pending = live && /^[\w-]+$/.test(agentId) ? await readFile(join(directory, "hook-state", `dispositions-${agentId}.json`), "utf8").then(t => JSON.parse(t) as unknown, () => null) : null;
    return agentOpenWork((await store.snapshot()).workspaces, agentId, pending, Date.now());
  });
  handle(rpc.alertsRpc, async () => { await requireReady(); return alerts.list(); });
  handle(rpc.alertActRpc, async ({ id, value }) => {
    await requireReady();
    // Built on each read, not kept with the alerts: its button is the switch itself.
    if (id === `follow-up/${SOURCES_OFF_KEY}`) { await features.set("compass", true); feeds.home(); return { ok: true, text: "Sources is on." }; }
    const parsed = parseAlertId(id);
    if (!parsed) throw new Error(`${id} isn't an item id (<plugin>/<key>).`);
    return alerts.act(parsed.source, parsed.key, value);
  });
  handle(rpc.prOwnerRpc, async ({ repo, number }, { paseo }) => {
    await requireReady();
    const owner = prOwner(await store.snapshot(), repo, number);
    if (!owner) return { owner: null };
    const agent = (await paseo.agents.ref(owner.agentId).refresh())?.agent;
    if (!agent || agent.archivedAt || agent.workspaceId !== owner.workspaceId) return { owner: null };
    return { owner };
  });
  handle(rpc.prWorkspacesRpc, async ({ repo, number }, { paseo }) => {
    await requireReady();
    const state = await store.snapshot();
    if (!browserRepositories(state).includes(repo.toLowerCase())) return { tracked: false, workspaces: [], more: 0 };
    const entries = await Promise.all(prClaims(state, repo, number).map(async workspace => {
      // A read that fails says nothing about the agent: leave that claim out rather than call its agent closed.
      const read = await paseo.agents.ref(workspace.mainAgentId).refresh().then(r => ({ agent: r?.agent }), () => null);
      if (!read) return null;
      const agent = read.agent;
      return { workspace, agent: agent && !agent.archivedAt && agent.workspaceId === workspace.id ? agent : null };
    }));
    const view = browserWorkspaces(entries.filter(e => e !== null));
    return { tracked: true, ...view, workspaces: view.workspaces.map(w => ({ ...w, title: w.title.slice(0, 200), agentStatus: w.agentStatus.slice(0, 40), state: w.state.slice(0, 200) })) };
  });
  handle(rpc.listRpc, async ({ since, patch, maps }) => { if (waiting) return { workspaces: [], full: false, removed: [], error: waiting }; await ready; const { stampsOnly: _s, ...answer } = listCache.answer(await store.snapshot(), since, { patch, maps }); return { ...answer, error: loadError ?? hookError ?? writeHealth.message() ?? engine.error }; });
  // Settled history is bounded (shared/history.ts boundHistory); the Activity card pages the rest with follow.activity.
  handle(rpc.getRpc, async ({ workspaceId }) => { if (waiting) return { workspace: null, error: waiting }; await ready; const state = await store.snapshot(); const w = state.workspaces.find(w => w.id === workspaceId && w.enable_tracking);
    // `revision`: the list revision this read is at, so the client never lets it replace a newer list copy and re-reads
    // when the list copy moves past it (a-delta-feed-heals-itself, invariant 290).
    return { workspace: w ? boundHistory(w) : null, revision: listCache.revisionAt(state), error: loadError ?? hookError ?? writeHealth.message() ?? engine.error }; });
  handle(rpc.activityRpc, async ({ workspaceId, tab, query, offset, limit }) => {
    const empty = { timeline: [], questions: [], offset: 0, total: 0, counts: { timeline: 0, questions: 0 }, all: 0 };
    if (waiting) return { ...empty, error: waiting };
    await ready;
    const w = (await store.snapshot()).workspaces.find(w => w.id === workspaceId && w.enable_tracking);
    if (!w) return { ...empty, error: "This workspace isn't followed." };
    return { ...activityPage(w, { tab, query, offset, limit }), error: null };
  });
  /**
   * workspace_status `load` (coordination section 3): the main agent's messages in the last hour by source, and the
   * hand-offs waiting. Facts, so Coordination tips off keeps them. `lastHour` is null while the Needs-you inbox is off:
   * the messages are counted where it classifies them, and unknown is not none.
   */
  /** Who wrote most of it, for the advice: at most two agents by title, only when they wrote more than once each. */
  const loadWriters = (agentId: string) => {
    const top = turnLoad.writers(agentId).flatMap(x => { const title = x.count > 1 ? gateway.directory.cached(x.id)?.title?.trim() : null; return title ? [{ title: shortTitle(title), count: x.count }] : []; });
    return top.length ? { count: top.reduce((n, x) => n + x.count, 0), titles: top.map(x => x.title) } : null;
  };
  const mainLoad = async (w: Workspace) => ({
    lastHour: (await inboxSettings().catch(() => null))?.enable_inbox ? turnLoad.counts(w.mainAgentId) : null,
    handoffsWaiting: handoffsWaiting(w), agentMessagesPerHour: await agentSettings.agentMessagesPerHour(),
  });
  /**
   * workspace_status `coordination` (coordination-lanes-follow-files): the band, the lanes (task ids, owners, the files
   * that joined them) and the hot files. Facts, so Coordination tips off keeps them. Absent with no open task and no hot file.
   */
  const coordinationOf = (w: Workspace) => {
    const { band, lanes, hot } = lanesOf(w);
    return lanes.length || hot.length ? { coordination: { band, lanes: lanes.map(l => ({ tasks: l.tasks.map(id => id.slice(0, 8)), owners: l.owners, ...(l.shared.length ? { shared: l.shared } : {}) })), hotFiles: hot.slice(0, 10) } } : {};
  };
  /**
   * workspace_status `moving` (working-means-something-is-moving, agent parity for the task rows): each working or
   * waiting task's row as the developer sees it, what moves it, and since when nothing has (stopped). Absent with none,
   * and while What moves a task is off (the rows then read as before).
   */
  const movingOf = (w: Workspace, page: { offset?: number; limit?: number } = {}) => {
    if (w.taskMovers === false) return {};
    const now = Date.now();
    return movingPage(movingView(w, o => taskStatus(o, w, w.taskAgents ?? {}, now).text, now), page);
  };
  /**
   * workspace_status `nothingMoving` (a-nudge-checks-the-leaf-first, agent parity for the Stop hook's list): the
   * handed-off tasks nothing moves, each with its evidence. Absent with none, and while the switch is off.
   */
  /** workspace_status `closedByFollowUp` (985.2): the tasks Follow-up closed in the last day, each with its notice. */
  const closedStatus = (w: Workspace) => { const lines = closedLines(w, Date.now()); return lines.length ? { closedByFollowUp: lines } : {}; };
  const nothingMovingStatus = (w: Workspace) => { const list = listOf(w); return list?.length ? { nothingMoving: list.map(e => e.line) } : {}; };
  handle(rpc.syncWorkspaceRpc, async ({ agentId, summary, milestone, answered }, { paseo }) => {
    await requireReady();
    const workspaceId = await callerWorkspaceId(agentId, paseo, false);
    const w = agentWorkspace(await store.snapshot(), agentId, "write", workspaceId, "pr");
    if (w.archived) throw new Error(`Only an active workspace root agent can confirm sidebar sync: expected ${w.mainAgentId}, received ${agentId}.`);
    // What the agent is working on (shared/now.ts): stored per agent on the record, so every surface reads it with
    // the rest of the workspace. Omitted keeps the last one; null clears it; the same one again writes nothing.
    if (milestone !== undefined) await store.mutateWorkspace(w.id, current => {
      const before = current.milestones?.[agentId];
      if (milestone === null) { if (before) delete current.milestones![agentId]; return; }
      const next = { now: milestone.now, done: milestone.done ?? [], next: milestone.next ?? [] };
      if (before && JSON.stringify([before.now, before.done, before.next]) === JSON.stringify([next.now, next.done, next.next])) return;
      current.milestones = { ...current.milestones, [agentId]: { ...next, at: new Date().toISOString() } };
    });
    await agentHooks.confirm(w.id, agentId, summary);
    const due = await agentHooks.dueFor(w, agentId, Date.now(), listOf(w) === null);
    // The load advice (coordination section 3): the main agent's messages from agents this hour at or above the
    // threshold, at most once an hour, and only while Coordination tips is on (the counts stay in workspace_status).
    const load = w.mainAgentId === agentId ? turnLoad.counts(agentId) : null;
    const advice = load && load.agents >= await agentSettings.agentMessagesPerHour() && await gate("coordination:load") && turnLoad.advise(agentId) ? loadLine(load.agents, load.total, loadWriters(agentId), updateMode() === "live" && taskLinksOn) : null;
    // every-developer-turn-has-a-disposition: `answered` is the turn's disposition; the hook clears its pending line
    // (PostToolUse sees the call), so the worker only says it back.
    return { workspaceId: w.id, synced: true as const, ...(answered ? { answered: `Turn ${answered} recorded as answered in its turn.` } : {}), ...(due ? { due } : {}), ...(advice ? { coordination: advice } : {}) };
  });
  handle(rpc.workspaceNowRpc, async ({ agentId }, { paseo }) => {
    await requireReady();
    const workspaceId = await callerWorkspaceId(agentId, paseo);
    const w = agentWorkspace(await store.snapshot(), agentId, "read", workspaceId, "pr");
    // The inbox rows the worker already holds (no daemon read, nothing woken): the same rows every client draws from.
    // Before Paseo's agent list first loads there are none: each state then reads unknown, never a made-up idle.
    const rows = await inbox.list().then(list => list.rows, () => []);
    return { workspaceId: w.id, agents: workspaceNow(w, rows, Date.now()) };
  });
  // Finished items are a count plus the newest few, paged by history/offset/limit (shared/history.ts agentView), summary and full alike.
  handle(rpc.agentStatusRpc, async ({ agentId, detail, history, live, offset, limit }, { paseo }) => { await requireReady(); const workspaceId = await callerWorkspaceId(agentId, paseo); const w = agentWorkspace(await store.snapshot(), agentId, "read", workspaceId, "pr"); return agentView(w, { kind: history, live, offset, limit }, { dismissed: dismissedNeeds(w, Date.now()), dismissedAsk: await inbox.dismissedAsk(agentId), prWorkflow: prWorkflow.agentWorkflow(workspaceRepo(w), touchedRepos(w)), nextMessageInfo: nextMessageInfo(w, Date.now()), sending: sendingOf(w, Date.now(), { held: !governor.allowsBackground() }), cards: (await cards.list(w.id)).cards.map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, by: c.by })), load: await mainLoad(w), ...coordinationOf(w), ...movingOf(w, live === "tasks" ? { offset, limit } : {}), ...nothingMovingStatus(w), ...closedStatus(w) }, detail === "full" ? undefined : view => compact("workspace_status", {}, view)); });
  handle(rpc.activateRpc, async ({ workspaceId }) => { await requireReady(); return engine.activate(workspaceId); });
  handle(rpc.sendRpc, async ({ workspaceId, batchId }) => { await requireReady(); return engine.sendPending(workspaceId, batchId); });
  handle(rpc.recoverRpc, async ({ workspaceId }) => { await requireReady(); return engine.startRecovery(workspaceId); });
  handle(rpc.enrollRpc, async ({ agentId, workspaceId, goal }, { paseo }) => {
    await requireReady();
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent?.workspaceId || !await mayEnroll(await store.snapshot(), agent, async id => (await paseo.agents.ref(id).refresh())?.agent)) throw new Error("Choose an available main agent in this workspace.");
    if (workspaceId && workspaceId !== agent.workspaceId) throw new Error("The chosen agent belongs to another workspace.");
    await callerWorkspaceId(agentId, paseo);
    const workspace = await paseo.workspaces.ref(agent.workspaceId).refresh();
    if (!workspace) throw new Error("Workspace is unavailable.");
    return store.mutate(state => {
      // enroll_workspace states a new goal: it follows the workspace again even while Paseo has it archived.
      const w = agentWorkspace(state, agentId, "write", agent.workspaceId!, "owner", true);
      if (w) {
        if (w.goal !== goal) changed(w);
        w.goal = goal; w.title = workspace.name; w.archived = false;
      } else {
        throw new Error("Workspace tracking is initializing. Read workspace_status and retry shortly.");
      }
      return w;
    });
  });
  handle(rpc.registerPrRpc, async ({ agentId, repo: givenRepo, number: givenNumber, url, stack, parentNumber, disposition, state: recorded, agentMerges }, { paseo }) => {
    // A pasted link names the PR: GitHub's and Graphite's PR pages, or a GitLab merge request on any host.
    const linked = url ? prOfUrl(url) : null;
    if (url && !linked) throw new Error("That link isn't a GitHub pull request or a GitLab merge request. Give its URL, or repo and number.");
    const repo = linked ? (linked.forge === "gitlab" ? linked.repo.toLowerCase() : linked.repo) : givenRepo;
    const number = linked?.number ?? givenNumber;
    if (!repo || !number) throw new Error("Give the PR's url, or its repo and number.");
    await requireReady();
    let registered = prKeyOf(repo, number);
    // a-task-s-agent-updates-its-task: a task's agent registers its PR in its task's workspace, as the PR's owner.
    const caller = await nonRootCaller(agentId, paseo);
    const link = caller && registerTasks(caller.state, agentId, caller.owners, registered, caller.workspaceId);
    const workspaceId = link ? link.workspaceId : await callerWorkspaceId(agentId, paseo);
    // register-checks-the-pr-exists (invariant 1059): a PR not tracked yet is checked with its host once (cost 1) before it is stored, so a
    // mistyped slug is refused with the host's answer instead of showing as a dead, Closed PR. Uncertain: stored as before.
    const tracked = (await store.snapshot()).workspaces.some(w => w.id === workspaceId && !!findPr(w.prs, registered));
    if (!tracked) {
      const refused = missingPrError(await github.prExists(repo, number), repo, number);
      if (refused) throw new Error(refused);
    }
    const result = await store.mutate(state => {
      const w = link ? registerWorkspace(state, agentId, caller!, registered) : agentWorkspace(state, agentId, "write", workspaceId, "pr");
      const { altered, key } = registerPr(w, agentId, { repo, number, stack, parentNumber, disposition, state: recorded, agentMerges });
      registered = key;
      if (altered) changed(w); return w;
    });
    void engine.nudge(result.id); return { ...result, registered };
  });
  handle(rpc.excludeStackRpc, async ({ agentId, stack, reason, obligationIds, prs }, { paseo }) => {
    await requireReady();
    const workspaceId = await callerWorkspaceId(agentId, paseo);
    // a-reply-never-re-reads-its-own-write: the record comes back from the write itself, never found again afterwards.
    let excluded!: ReturnType<typeof excludeStack>;
    const result = await store.mutate(state => {
      const w = agentWorkspace(state, agentId, "write", workspaceId);
      excluded = excludeStack(w, stack, reason, obligationIds, new Date().toISOString(), prs);
      return w;
    });
    void engine.nudge(result.id); return { ...result, excluded };
  });
  handle(rpc.obligationRpc, async ({ agentId, workingAgentId, ...input }, { paseo }) => {
    await requireReady();
    // a-hand-off-carries-its-task, a-task-s-agent-updates-its-task: a linked builder, or the task's working agent or one
    // of its descendants, updates only that task's status, evidence, recheck, afterPrs and waitsFor (shared/task-links.ts).
    const link = await taskCaller(agentId, input.id, paseo);
    const workspaceId = link ? link.workspaceId : await callerWorkspaceId(agentId, paseo);
    // Coordination tips (docs/coordination.md): asked before the write, so the mutation stays synchronous.
    const tips = !link && await gate("coordination:note");
    // parked-names-its-wake: a waiting task that names nothing that wakes it gets one note in the reply.
    const parkedNote = await gate("parked-wakes:note");
    // A named worker must be an agent Paseo knows (directory metadata; nothing is loaded).
    if (!link && workingAgentId && workingAgentId !== agentId && !await gateway.directory.find(workingAgentId)) throw new Error("workingAgentId isn't an agent Paseo knows. Pass the id of the agent doing the task, or leave it out to record yourself.");
    // an-ask-carries-what-it-points-at: a task's ask carries links as a question does, a linked picture as a picture card.
    const canShow = await cardsOn();
    if (!link) await requireCards(workspaceId, input.links);
    const pictures = link ? null : await askPictures(agentId, workspaceId, input.links, paseo);
    if (pictures) input = { ...input, links: pictures.links };
    const result = await store.mutate(state => {
      const w = link ? taskWorkspace(state, agentId, link) : agentWorkspace(state, agentId, "write", workspaceId);
      const asked = link ? linkedUpdate({ ...input, workingAgentId }, w.obligations.find(o => o.id === link.taskId)!, id => { try { return resolveTask(w, id).id === link.taskId; } catch { return false; } }, link.via) : { ...input, workingAgentId };
      // A refusal is taught with one valid call (errors-teach-with-an-example), except one that lists the workspace's
      // tasks by id (an unknown id, a similar open task): its lines are the fix.
      let obligation: ReturnType<typeof updateObligation>;
      // Lanes and hot files before the write (coordination-lanes-follow-files): only with tips on, nothing otherwise.
      const before = tips ? lanesOf(w) : null;
      // One ask, one task (every-developer-turn-has-a-disposition): a second developer turn on a task says so.
      const asks: { secondAsk?: string } = {};
      const words = new Map(updatesOn ? w.obligations.map(o => [o.id, taskWords(o)]) : []);
      try { obligation = updateObligation(w, { ...asked, caller: agentId, canShow }, asks); }
      catch (error) { throw listsTasks(error) || pointsRefusal(error) ? error : new Error(teach("update_obligation", (error as Error).message)); }
      if (link) auditTask(obligation, { agentId, via: link.via, at: new Date().toISOString() });
      syncTaskQuestions(w, Date.now());
      // the-task-is-the-report: the main agent hears another agent's update by itself; that agent needs no message for it.
      const heard = updatesOn && noteUpdate(w, obligation, words.get(obligation.id) ?? null, agentId, Date.now());
      // one-decision-one-card: say so when the blocked task is already asked (or answered) as a question.
      // The rules of the fields this call set (trigger, communication) come with its reply (agent-text-has-one-home).
      // A write that makes a file hot names it, once (coordination-lanes-follow-files).
      const after = before ? lanesOf(w) : null;
      const hot = before && after ? hotNote(before.hot, after.hot) : null;
      const note = [coverNote(w, obligation.id), (input.text || input.command) ? explainsNote(w, obligation.id) : null, ...(pictures?.notes ?? []), ...agentText.fieldNotes(input), asks.secondAsk ? agentText.secondAskLine(asks.secondAsk) : null, parkedNote && obligation.status === "waiting" && !namedWake(obligation, w, Date.now(), { recheck: false }) ? agentText.NOTHING_NAMED_NOTE : null, hot ? agentText.hotFileLine(hot.path, hotWhere(hot)) : null, heard && !updatesDry ? agentText.UPDATE_HEARD_NOTE : null].filter(Boolean).join(" ");
      changed(w); return { ...w, updatedObligationId: obligation.id, ...(note ? { note } : {}) };
    });
    void engine.nudge(result.id);
    // Only the call that makes it wait hears it, not every later update of the task.
    if (!input.afterPrs && !input.trigger && !input.dependencyStage) return result;
    const waits = await deployNote(result, result.obligations.find(o => o.id === result.updatedObligationId));
    return waits ? { ...result, note: [result.note, waits].filter(Boolean).join(" ") } : result;
  });
  /** Agent cards are on (Display enable_cards): off, no agent is told to show one. */
  const cardsOn = async () => (await inboxSettings()).enable_cards;
  /** A link to a card must name one this workspace shows (show it first). */
  const requireCards = async (workspaceId: string, links: readonly { card?: string }[] | undefined) => {
    if (!links?.some(l => l.card)) return;
    const shown = new Set((await cards.list(workspaceId)).cards.map(c => c.id));
    for (const l of links) if (l.card && !shown.has(l.card)) throw new Error(`No card ${l.card} in this workspace. Show it with show_card first, then link it: links:[{card:"${l.card}"}].`);
  };
  /** The ask's links with each linked picture shown as a card (server/ask-pictures.ts); null when none is a path. */
  const askPictures = async <L extends AskLink>(agentId: string, workspaceId: string, links: readonly L[] | undefined, paseo: PaseoApi) => {
    if (!links?.some(l => l.path)) return null;
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent?.cwd) return null;
    const asked = new Set((await store.snapshot()).workspaces.find(w => w.id === workspaceId)?.questions.filter(questionOpen).flatMap(q => (q.links ?? []).flatMap(l => l.card ? [l.card] : [])) ?? []);
    const saved = (await cards.list(workspaceId)).cards;
    const held = (id: string) => asked.has(id) ? cardMedia(saved.find(c => c.id === id) ?? { blocks: [] })[0]?.hash ?? null : null;
    const out = await picturesAsCards(links, { cards, workspaceId, author: { agentId, title: agent.title ?? null, root: agent.cwd }, held });
    if (out.shown) { await stampCards(workspaceId); feeds.workspaces(); }
    return out;
  };
  /**
   * The record an agent's own questions are on, changed in one write: its workspace's, or the Assistant's own
   * (`assistant`), which has no tracked workspace. Every other caller keeps the usual access rules.
   */
  const onOwnAsks = async <T>(agentId: string, paseo: PaseoApi, work: (w: Workspace) => T): Promise<T> => {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (agent && await assistantHolder(agent, currentAssistant, store)) return store.mutateWorkspace(ASSISTANT_KEY, work);
    const workspaceId = await callerWorkspaceId(agentId, paseo);
    return store.mutate(state => work(agentWorkspace(state, agentId, "write", workspaceId)));
  };
  handle(rpc.askQuestionRpc, async ({ agentId, ...input }, { paseo }) => {
    await requireReady();
    const workspaceId = await callerWorkspaceId(agentId, paseo);
    const mode = await questionMode(); const canShow = await cardsOn();
    await requireCards(workspaceId, input.links);
    // ask-links-reach-the-card: a picture linked by path shows as a picture on the question's card.
    const pictures = await askPictures(agentId, workspaceId, input.links, paseo);
    const asked = await store.mutate(state => {
      const w = agentWorkspace(state, agentId, "write", workspaceId);
      const { supersedes, replaces = [], ...ask } = { ...input, ...(pictures ? { links: pictures.links } : {}) };
      const { question, instruction, outcome, of } = askQuestion(w, agentId, ask, mode, Date.now(), { via: "ask", canShow, supersedes: [...replaces, ...(supersedes ? [supersedes] : [])] });
      // A card a blocked task made for this decision closes now (one-decision-one-card), not on the next tick.
      if (outcome !== "duplicate") { syncTaskQuestions(w, Date.now()); changed(w); }
      return { workspaceId: w.id, question, mode, instruction: [instruction, stillOpenNote(w, [question.id], Date.now()), ...(pictures?.notes ?? [])].filter(Boolean).join(" "), outcome, of };
    });
    // About something the developer asked for on a line: it reaches them there, through the Assistant.
    if (asked.outcome !== "duplicate") void decisionsOpened(agentId, asked.workspaceId, [asked.question]);
    return asked;
  });
  handle(rpc.recordAnswerRpc, async ({ agentId, id, choice, words }, { paseo }) => {
    await requireReady();
    // heard-words-allow-nothing: words that were only heard since it was asked are no answer, whoever records them.
    const state = await store.snapshot(), own = [state.assistant, ...state.workspaces].find(w => w?.mainAgentId === agentId && w.questions.some(q => q.id === id && questionOpen(q)));
    const asked = id === "card" ? (await inbox.brief(agentId))?.at : own?.questions.find(q => q.id === id)?.askedAt;
    if (asked) await requireAnswerNotHeard(limit => chatTail(options => paseo.agents.ref(agentId).timeline.refetch(options as never), limit), agentId, senderSources, Date.parse(asked), Date.now(), id);
    // Invariant 280: "card" is the caller's own open card, in any workspace (the inbox holds it, not the workspace).
    if (id === "card") return { workspaceId: (await trackedMain(agentId))?.id ?? null, brief: await inbox.recordReply(agentId) };
    return onOwnAsks(agentId, paseo, w => ({ workspaceId: w.id, question: recordAnswer(w, agentId, id, choice, words, Date.now()) }));
  });
  handle(rpc.withdrawQuestionRpc, async ({ agentId, id, reason }, { paseo }) => {
    await requireReady();
    // As with record_answer: "card" is the caller's own open card, in any workspace.
    if (id === "card") return { workspaceId: (await trackedMain(agentId))?.id ?? null, brief: await inbox.withdrawCard(agentId, reason) };
    return onOwnAsks(agentId, paseo, w => ({ workspaceId: w.id, question: withdrawQuestion(w, agentId, id, reason, Date.now()) }));
  });
  // Cards (server/cards.ts): what an agent shows the developer in the workspace view. Main agents and contributors.
  /** The workspace's copy of its card list (`shownCards`): a change moves its updatedAt, so open views read the cards again. */
  const stampCards = async (workspaceId: string) => {
    const shown = (await cards.list(workspaceId)).cards.map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, by: c.by, keep: c.keep }));
    await store.mutateWorkspace(workspaceId, w => {
      if (JSON.stringify(w.shownCards ?? []) === JSON.stringify(shown)) return;
      w.shownCards = shown; w.updatedAt = new Date().toISOString();
    }).catch(e => console.warn("[follow-up] couldn't note a workspace's cards:", e));
  };
  /** What the workspace's main agent asks in Needs you now, a needs_you of the turn still running included. */
  const openAsk = async (w: Workspace) => !w.mainAgentId ? null : openAskOf(await inbox.brief(w.mainAgentId), await readFile(needsYouPath(w.mainAgentId), "utf8").then(t => JSON.parse(t) as NeedsYouRecord).catch(() => null), inbox.currentTurn(w.mainAgentId));
  handle(rpc.showRpc, async ({ agentId, ...input }, { paseo }) => {
    await requireReady();
    // The Assistant's cards live in its chat only (docs/assistant-cards.md, Q2=A): kept under one reserved key for
    // read-back and the cap, never in a workspace view; blocks that read files are refused (its folder is home).
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (agent && await assistantCaller(agent, currentAssistant)) {
      const refused = assistantBlockRefusal(input);
      if (refused) throw new Error(refused);
      return { workspaceId: null, ...await cards.show(ASSISTANT_CARDS, { agentId, title: "Assistant", root: directory }, input) };
    }
    const workspaceId = await callerWorkspaceId(agentId, paseo);
    const w = agentWorkspace(await store.snapshot(), agentId, "write", workspaceId, "pr");
    if (!agent?.cwd) throw new Error("show_card: can't find your workspace's folder.");
    // an-ask-carries-what-it-points-at: a card an open question links stays while the question does.
    const asking = w.questions.filter(q => questionOpen(q) && q.links?.some(l => l.card === input.id)).map(q => q.id);
    const held = input.remove ? cardHeld(String(input.id), w.questions, await openAsk(w)) : null;
    if (held) throw new Error(held);
    const out = await cards.show(w.id, { agentId, title: agent.title ?? null, root: agent.cwd }, input);
    if (out.shown && asking.length) out.notes.push(`${asking.join(", ")} link${asking.length === 1 ? "s" : ""} this card, so the developer now sees this version with it.`);
    // A read-back (the id alone) or a no-op remove writes nothing, so nothing moves.
    if (out.shown || out.removed) { await stampCards(w.id); feeds.workspaces(); }
    return { workspaceId: w.id, ...out };
  });
  /** The agent the card's freshness follows: running since its latest prompt, or idle. Null when Paseo doesn't list it. */
  const agentNow = (id: string): AgentNow => {
    const a = gateway.directory.cached(id) as { status?: string; lastUserMessageAt?: string | null; updatedAt?: string } | undefined;
    if (!a) return null;
    const running = ["running", "initializing"].includes(a.status ?? "");
    const since = Date.parse((running ? a.lastUserMessageAt : a.updatedAt) ?? "");
    return { running, since: Number.isFinite(since) ? since : null };
  };
  handle(rpc.cardsRpc, async ({ workspaceId }) => {
    await requireReady();
    const w = findWorkspace(await store.snapshot(), workspaceId);
    const list = await cards.list(w.id);
    const now = Date.now();
    // The open question pointing at a card ("Q12 · Ship the dark slides?"), from its links' card field.
    const asked = new Map<string, string>();
    for (const q of w.questions) if (!q.answer && !q.closed) for (const l of q.links ?? []) if (l.card && !asked.has(l.card)) asked.set(l.card, q.id);
    // A given secret the store no longer has (its lifetime ran out, the workspace was archived) draws "Expired".
    const liveSecrets = list.cards.some(c => c.blocks.some(b => b.type === "secret")) ? new Set((await secretStore.list().catch(() => [])).map(r => r.id)) : new Set<string>();
    return {
      sizes: await cards.sizes(list.cards),
      cards: list.cards.map(c => ({ ...c, blocks: markExpired(c.blocks, liveSecrets, now), freshness: freshness(c, agentNow(c.by), now), summary: cardSummary(c), contents: cardContents(c), question: asked.get(c.id) ?? null })),
      removed: list.removed.map(r => ({ id: r.id, title: r.title, removedAt: r.removedAt })),
    };
  });
  handle(rpc.cardMediaRpc, async ({ workspaceId, hash, width }) => { await requireReady(); return cards.media(findWorkspace(await store.snapshot(), workspaceId).id, hash, width); });
  // The eye and Copy of a given secret (invariant 1020): the value read now for this one client, never kept or logged.
  handle(rpc.secretRevealRpc, async ({ workspaceId, card, block }) => { await requireReady(); return cards.revealSecret(findWorkspace(await store.snapshot(), workspaceId).id, card, block); });
  handle(rpc.cardActRpc, async ({ workspaceId, id, action }, context) => {
    await requireReady();
    const w = findWorkspace(await store.snapshot(), workspaceId);
    let result: { ok: boolean; message: string };
    // The developer may remove any card; an agent never takes one from under an open question (an-ask-carries-what-it-points-at).
    const held = action === "remove" && actorOf(context).kind === "agent" ? cardHeld(id, w.questions, await openAsk(w)) : null;
    if (held) throw new Error(held);
    if (action === "remove") { const ok = await cards.remove(w.id, id); result = { ok, message: ok ? "Removed." : "That card is already gone." }; }
    else if (action === "undo") result = await cards.undo(w.id, id);
    else { const ok = await cards.keep(w.id, id, action === "keep"); result = { ok, message: ok ? (action === "keep" ? "Kept." : "No longer kept.") : "That card is gone." }; }
    await stampCards(w.id);
    feeds.workspaces();
    if (action === "remove") void cards.sweep().catch(() => undefined);
    return result;
  });
  // Linked items: the agent's own workspace (main or a contributor), and the developer's list for any workspace.
  const linkReceipt = (workspaceId: string, r: LinkResult) => r.ok
    ? { workspaceId, ok: true, key: r.key, pending: r.pending, message: r.pending ? r.message : `${r.created ? "Linked" : "Already linked"}: ${r.item.title ? `${r.key} · ${r.item.title}` : r.key}.${r.note ? ` ${r.note}` : ""}` }
    : { workspaceId, ok: false, key: null, pending: false, message: r.reason };
  const linkedDerived = (w: Workspace) => ({ spec: w.spec?.url ? { url: w.spec.url, title: w.spec.title ?? null } : null, artifacts: w.artifacts ?? [] });
  handle(rpc.linkItemRpc, async ({ agentId, ref, why, title }, { paseo }) => {
    await requireReady();
    const w = agentWorkspace(await store.snapshot(), agentId, "write", await callerWorkspaceId(agentId, paseo), "pr");
    return linkReceipt(w.id, await linked.link(w.id, ref, { origin: "registered", by: agentId, why, title }));
  });
  handle(rpc.unlinkItemRpc, async ({ agentId, ref, reason }, { paseo }) => {
    await requireReady();
    const w = agentWorkspace(await store.snapshot(), agentId, "write", await callerWorkspaceId(agentId, paseo), "pr");
    const { removed, key, other } = await linked.unlink(w.id, ref, agentId, reason);
    return { workspaceId: w.id, ok: true, key, pending: false, message: removed ? `Unlinked ${key}. It stays out unless the developer adds it back.` : other ? `The ${key} at that link wasn't linked; it is now kept out. Another organization's ${key} is linked here and stays.` : `${key} wasn't linked; it is now kept out.` };
  });
  handle(rpc.linkedItemsRpc, async ({ workspaceId }) => {
    await requireReady();
    const w = findWorkspace(await store.snapshot(), workspaceId);
    return linked.view(w.id, linkedDerived(w));
  });
  handle(rpc.linkedIndexRpc, async () => {
    await requireReady();
    // Archived workspaces stay searchable on Home, so their links do too.
    return { workspaces: await linked.searchIndex() };
  });
  handle(rpc.setLinkedItemsRpc, async (input, context) => {
    await requireReady();
    const by = actorBy(actorOf(context));
    const w = findWorkspace(await store.snapshot(), input.workspaceId);
    let message: string | null = null;
    if (input.action === "add") {
      const r = await linked.link(w.id, input.ref, { origin: "manual", by, title: input.title });
      if (!r.ok) throw new Error(r.reason);
      message = r.pending ? r.message : r.note ?? null;
    } else if (input.action === "remove") {
      // The spec and published artifacts are derived: removing one records the exclusion, and the view leaves it out.
      await linked.unlink(w.id, input.ref, by, null);
    } else if (!await linked.undo(w.id, input.ref)) message = "Nothing to undo, or this key was linked again since.";
    return { ...await linked.view(w.id, linkedDerived(w)), message };
  });
  handle(rpc.workspaceSpecRpc, async (input, context) => {
    await requireReady();
    const links = await linkedStore.read();
    return store.mutate(state => {
      const w = findWorkspace(state, input.workspaceId);
      if (!w.enable_tracking || w.archived) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      developerSetSpec(w, input, Date.now(), actorOf(context));
      fillWorkspaceTitles(w, localTitles(state.workspaces, links));
      return w;
    });
  });
  handle(rpc.dismissQuestionRpc, async ({ workspaceId, questionId, undo }, context) => { await requireReady(); return engine.dismiss(workspaceId, questionId, !!undo, actorOf(context)); });
  // dismissing-anything-in-needs-you-sends-the-agent-nothing: one path for every kind; only records change.
  handle(rpc.dismissRpc, async ({ workspaceId, key, agentId, issue, compass: note, alert, undo }, context) => {
    await requireReady();
    const actor = actorOf(context);
    if (agentId) return inbox.dismiss(agentId, !!undo, actor);
    if (note) return compass!.removeSuggestion(note, !!undo);
    if (alert === `follow-up/${INVITE_KEY}`) return sourceSetup!.removeInvite(!!undo);
    if (alert === `follow-up/${SOURCES_OFF_KEY}`) return sourceSetup!.removeOffRow(!!undo);
    if (alert === `follow-up/${DEPLOY_CHECK_KEY}`) return deployHealth.remove(!!undo);
    // Another plugin's row: Remove also tells the plugin when it asked to be told (`dismissRpc`); the note says which.
    if (alert) {
      const id = parseAlertId(alert); if (!id) throw new Error(`${alert} isn't an item id (<plugin>/<key>).`);
      const out = await alerts.dismissHome(id.source, id.key, !!undo);
      const secret = undo ? null : secretRequestIdOf(alert);
      const told = undo ? null : secret ? await secretRequests.decline(secret).catch(() => null) : await alerts.tellRemoved(id.source, id.key, null).catch(() => null);
      return told ? { ...out, note: told } : out;
    }
    // "Nobody's on it" is one row per issue: its Remove takes the queue's raise and every Compass ask on it.
    if (issue) {
      // Without the rows it goes by the organization the item names, and the raise is dismissed all the same.
      const rows = undo || !issue.includes("/") ? undefined : (await nobodyOnIt().catch(() => undefined))?.needs;
      const asks = await compass?.removeIssue(issue, !!undo, rows).catch(() => 0) ?? 0;
      try { return await linearQueue!.dismissRaise(issue, !!undo); }
      catch (error) { if (asks) return { name: keyOfRef(issue).toUpperCase() }; throw error; }
    }
    const out = await store.mutateWorkspace(workspaceId!, w => {
      const r = undo ? undoDismissItem(w, key!, actor) : dismissItem(w, key!, actor, Date.now());
      w.updatedAt = new Date().toISOString();
      return r;
    });
    const plugin = !undo && key!.startsWith("alert:") ? parseAlertId(key!) : null;
    // A secret request's Remove declines it: no file, and the agent hears so (server/secret-requests.ts).
    const secret = plugin ? secretRequestIdOf(key!) : null;
    const told = secret ? await secretRequests.decline(secret).catch(() => null) : plugin ? await alerts.tellRemoved(plugin.source, plugin.key, workspaceId!).catch(() => null) : null;
    return told ? { ...out, note: told } : out;
  });
  handle(rpc.answerQuestionRpc, async ({ workspaceId, questionId, choice, words, action, images, asked, askedText, starts, whole }, context) => {
    await requireReady();
    // Images go only with a send (Copy and Put in chat send nothing).
    return withImages(action === "send" || action === "resend" ? images : undefined, refs => engine.answer(workspaceId, questionId, choice, words, action, actorOf(context), refs, asked, askedText, { starts, whole }), true);
  });
  // Open in terminal reports the end (invariant 1537): what the tab starts, and what its command's end does to the ask.
  const commandAsks = async ({ workspaceId, command }: { workspaceId: string; command: string }) => {
    const w = (await store.snapshot()).workspaces.find(w => w.id === workspaceId);
    return { w, questions: w && !w.archived ? w.questions.filter(q => questionOpen(q) && q.command === command) : [], briefs: await inbox.commandBriefs(workspaceId, command) };
  };
  const commandIs = async (run: TerminalRun, now: { ran?: CommandEnd; running?: CommandRun }) => {
    const { questions, briefs } = await commandAsks(run);
    if (questions.length) await store.mutateWorkspace(run.workspaceId, w => { for (const q of w.questions) if (questions.some(o => o.id === q.id) && questionOpen(q)) { delete q.ran; delete q.running; Object.assign(q, now); } w.updatedAt = new Date().toISOString(); });
    for (const { agentId, brief } of briefs) await inbox.commandIs(agentId, brief.id, now);
    if (briefs.length) feeds.inbox();
  };
  /** No ask says this terminal's command runs, closed ones included: a dismissed ask can come back, and a row shows an answered one. */
  const notRunning = async (workspaceId: string, terminal: string) => {
    const here = (q: { running?: CommandRun }) => q.running?.terminal === terminal;
    if ((await store.snapshot()).workspaces.find(w => w.id === workspaceId)?.questions.some(here)) await store.mutateWorkspace(workspaceId, w => { for (const q of w.questions) if (here(q)) delete q.running; w.updatedAt = new Date().toISOString(); });
    if (await inbox.notRunning(terminal)) feeds.inbox();
  };
  const tellAskers = async (run: TerminalRun, at: number | string, text: string) => {
    const { w, questions, briefs } = await commandAsks(run);
    const agents = new Set([...questions.map(q => answerRecipients(w!, q)[0]), ...briefs.map(b => b.agentId)].filter((id): id is string => !!id));
    for (const agentId of agents) {
      const id = `terminal-run:${agentId}:${at}`;
      await queue.enqueueOnce(id, { id, kind: "message", key: run.workspaceId, ref: { agentId }, messageId: stableMessageId(id), text, priority: "now", state: "queued" });
    }
  };
  const terminalOutput = new TerminalOutput(join(directory, "terminal-output"));
  const terminalRuns = new TerminalRuns(join(directory, "terminal-runs"), {
    shell: () => process.env.SHELL,
    terminals: () => api.terminals,
    started: (run, at) => commandIs(run, { running: { terminal: run.terminal!, at: new Date(at).toISOString() } }),
    settled: run => notRunning(run.workspaceId, run.terminal!),
    signInOver: terminal => terminalScreens.signInOver(terminal),
    asks: run => commandIs(run, { running: { terminal: run.terminal!, at: new Date(run.at!).toISOString(), ...(run.asks ? { asks: true } : {}) } }),
    still: (run, startedAt, output) => tellAskers(run, `${startedAt}:still`, stillMessage(run.command, Date.now() - startedAt, output)),
    async lost(run, startedAt) {
      await commandIs(run, { ran: { code: null, ms: Date.now() - startedAt, at: new Date().toISOString() } });
      await tellAskers(run, startedAt, lostMessage(run.command));
    },
    async stopped(run, startedAt, output) {
      const { questions, briefs } = await commandAsks(run), reason = "you stopped its command";
      await tellAskers(run, startedAt, stoppedMessage(run.command, Date.now() - startedAt, output));
      if (questions.length) await store.mutateWorkspace(run.workspaceId, w => { for (const q of w.questions) if (questions.some(o => o.id === q.id) && closeAsk(q, { at: Date.now(), reason, by: null, auto: "stopped" })) delete q.running; w.updatedAt = new Date().toISOString(); });
      await inbox.apply(briefs.map(({ agentId, brief }) => ({ agentId, event: { type: "ask_ended", briefId: brief.id, why: reason } })));
    },
    asked: async run => { const { questions, briefs } = await commandAsks(run); return !!(questions.length || briefs.length); },
    save: (run, end, output) => terminalOutput.save(run.workspaceId, String(end.endedAt), output),
    async worked(run, end, output) {
      const { questions, briefs } = await commandAsks(run), note = workedNote(run.command, end, output);
      for (const q of questions) await engine.answer(run.workspaceId, q.id, TASK_DONE.letter, note, "send", FOLLOW_UP);
      for (const { agentId, brief } of briefs) await inbox.briefAction(agentId, { briefId: brief.id, move: "done", note }, FOLLOW_UP);
    },
    async failed(run, end, output) {
      await commandIs(run, { ran: { code: end.code, ms: end.endedAt - end.startedAt, at: new Date(end.endedAt).toISOString(), ...(run.share && run.signIn ? { signIn: true } : {}) } });
      await tellAskers(run, end.startedAt, failedMessage(run.command, end, output));
    },
  });
  const terminalScreens = new TerminalScreens(withDaemon, undefined, id => void terminalRuns.signedIn(id).catch(() => undefined), (id, address) => terminalRuns.signInOver(id, address), id => terminalRuns.cameBack(id));
  // An ask whose run is gone (its files were deleted while Follow-up was off) never says Running for good: Done comes back.
  void ready.then(async () => {
    if (stopped) return; void terminalOutput.sweep().catch(() => undefined); await terminalRuns.restore();
    const unheard = async (open: boolean, workspaceId: string | null | undefined, command: string | null | undefined, running: CommandRun | undefined) => {
      if (!workspaceId || !running || terminalRuns.hears(running.terminal)) return;
      if (open && command) await commandIs({ workspaceId, command, createdAt: 0, told: 0 }, { ran: { code: null, ms: 0, at: new Date().toISOString() } });
      await notRunning(workspaceId, running.terminal);
    };
    for (const w of (await store.snapshot()).workspaces) for (const q of w.questions) await unheard(questionOpen(q), w.id, q.command, q.running);
    for (const e of Object.values((await inbox.store.snapshot()).entries)) if (e.brief) await unheard(e.brief.state === "open", e.brief.workspaceId, e.brief.command, e.brief.running);
  }).catch(() => undefined);
  handle(rpc.terminalRunRpc, async input => {
    await requireReady();
    const { questions, briefs } = await commandAsks(input);
    return { start: questions.length || briefs.length ? await terminalRuns.prepare(input) : null };
  });
  // Run on the card (run-on-the-card): a person's press. It runs only what an open ask shows, word for word.
  handle(rpc.commandRunRpc, async ({ run, stop, ...input }) => {
    await requireReady(); seen();
    if (stop) await terminalRuns.halt(input);
    const cwd = gateway.workspaceFolders.get(input.workspaceId) ?? gateway.workspaceCwds.get(input.workspaceId)?.[0] ?? null;
    const home = homedir(), folder = cwd && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd;
    let terminal: string | null = null;
    if (run) {
      const { questions, briefs } = await commandAsks(input);
      if (!questions.length && !briefs.length) throw new Error("This ask is closed, so its command wasn't run.");
      terminal = await terminalRuns.run({ ...input, ...run });
    }
    return { can: terminalRuns.canRun && !commandError(input.command), host: fleet.record()?.hosts.find(h => h.id === fleet.record()?.here)?.label ?? hostname(), folder: folder && shortFolder(folder), terminal, risks: risksOf(input.command), signIn: isSignIn(input.command), share: !SECRET_WORD.test(input.command), colours: TERMINAL_COLOURS };
  });
  // A sign-in that ends on this computer (a-sign-in-comes-back-to-its-command): a person's paste, never an agent's.
  handle(rpc.signInAnswerRpc, async ({ terminal, address }) => {
    const printed = terminalRuns.hears(terminal) ? await terminalScreens.answer(terminal, address) : null;
    if (typeof printed === "string") await terminalRuns.answered(terminal, printed);
    return { ok: !!printed };
  });
  handle(rpc.declareDoneRpc, async ({ agentId, summary }, { paseo }) => {
    await requireReady();
    const result = await engine.declareDone(agentId, summary, await callerWorkspaceId(agentId, paseo, false));
    // A Done that held, in a workspace the Assistant handed work to: the Assistant tells the developer where they asked.
    if (!result.blockers.length && !result.unconfirmed.length && !result.alreadyDone) void handoffs?.done(result.workspace.id, summary || null).catch(() => undefined);
    return result;
  });
  handle(rpc.acknowledgeRpc, async ({ agentId, batchId, outcome, result, humanOnly, waitingOn }, { paseo }) => {
    await requireReady();
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    try {
      const w = await engine.acknowledge(agentId, batchId, outcome, result, await callerWorkspaceId(agentId, paseo), humanOnly, waitingOn);
      await agentHooks.acknowledged(w.id, agentId, outcome, result).catch(() => undefined);
      return w;
    }
    catch (error) {
      if (agent?.workspaceId) await store.mutate(state => {
        const w = state.workspaces.find(w => w.id === agent.workspaceId);
        const b = w?.batches.find(b => b.id === batchId && ["sending", "sent", "blocked", "uncertain"].includes(b.state));
        if (b) { b.acknowledgmentError = { agentId, at: new Date().toISOString(), error: error instanceof Error ? error.message : "Acknowledgment rejected" }; if (b.state === "blocked" && !b.settledAt) b.result = `Acknowledgment was refused for agent ${agentId}: ${b.acknowledgmentError.error}`; }
      });
      throw error;
    }
  });
  handle(rpc.controlRpc, async input => {
    await requireReady();
    const w = await controlAndSend(store, engine, input, Date.now(), deviceZone.value);
    // An added check reaches the next message on this nudge, not the next tick (invariant 222).
    if (input.repairCheck) void engine.nudge(w.id);
    return w;
  });
  handle(rpc.refreshRpc, async ({ workspaceId }) => {
    await requireReady();
    // While GitHub is off, Refresh checks it again first (one gh check, on the click), so turning it on shows at once.
    const recheck = githubSetup().off() ? githubSetup().check().then(() => undefined, () => undefined) : Promise.resolve();
    // Its read stamps go out when the tick lands, not a feed window later: the open view reads no workspace again for them.
    void recheck.then(() => engine.tick({ workspaceId })).then(() => feeds.readsNow(), () => undefined);
    // A held pass still reads one followed workspace's PRs (Engine.run), and nothing else: an agent hears that it waits.
    const one = !!workspaceId && (await store.snapshot()).workspaces.some(w => w.id === workspaceId && w.enable_tracking && !w.archived);
    const answer: { ok: boolean; waits?: string } = engine.paused() && !one ? { ok: false, waits: REFRESH_WAITS } : { ok: true };
    return answer;
  });
  // GitHub's sign-in in Settings (docs/prs.md#signing-in-from-settings): nothing runs before a person presses Sign in.
  let signInMade: GithubSignIn | null = null;
  // Accounts only Follow-up uses (invariant 1404). A sign-in or removal the last worker didn't finish is put right first.
  const accounts = new GithubAccounts({ dir: directory, binary: () => githubSetup().binary() });
  setAddedAccounts(accounts); void ready.then(() => stopped ? undefined : accounts.restore()).catch(() => undefined);
  const githubSignIn = () => signInMade ??= new GithubSignIn({
    setup: githubSetup(), api: githubApi(), added: accounts,
    computer: () => { const f = fleet.record(); return f && f.hosts.length > 1 ? f.hosts.find(h => h.id === f.here)?.label ?? hostname() : null; },
    onSignedIn: () => { if (!stopped) void ready.then(() => { github.signedIn(); return engine.nudge(); }).then(() => feeds.readsNow(), () => undefined); },
  });
  handle(rpc.githubSignInRpc, async ({ action, login }) => { const s = githubSignIn(); return action === "remove" ? s.remove(login ?? "") : s[action === "read" ? "view" : action](); });
  handle(rpc.refineTasksRpc, async ({ workspaceId, tasks }) => {
    await requireReady();
    const result = await store.mutate(state => {
      const w = findWorkspace(state, workspaceId);
      if (!w.enable_tracking || w.archived) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      for (const edit of tasks) {
        const o = w.obligations.find(o => o.id === edit.id);
        if (!o || ["done", "waived", "working"].includes(o.status)) throw new Error("Task changed or is no longer editable. Refresh before refining it.");
        if (lifecycleWrite(o, edit) || edit.afterPrs.some(key => !w.prs.some(p => p.key === key))) throw new Error("Record concrete follow-up and owned PR dependencies.");
        if (o.title !== edit.title) o.previousTitles = [...(o.previousTitles ?? []), o.title];
        updateObligation(w, { ...edit, status: o.status, evidence: o.evidence });
      }
      changed(w); return w;
    });
    void engine.nudge(result.id); return result;
  });
  handle(rpc.taskTriggerRpc, async ({ workspaceId, obligationId, expectedRevision, trigger, afterPrs }) => {
    await requireReady();
    const result = await store.mutate(state => {
      const w = findWorkspace(state, workspaceId);
      if (!w.enable_tracking || w.archived) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      const o = w.obligations.find(o => o.id === obligationId);
      if (!o || o.revision !== expectedRevision || ["done", "waived", "working"].includes(o.status)) throw new Error("Task changed. Refresh it before saving the trigger.");
      if (w.batches.some(b => ["sending", "sent", "uncertain"].includes(b.state) && b.tasks.some(t => t.kind === "obligation" && t.target === o.id))) throw new Error("This task is assigned to the agent. Settle its batch before changing the trigger.");
      updateObligation(w, { id: o.id, title: o.title, status: o.status, evidence: o.evidence, afterPrs, trigger, enable_follow_up: !!trigger });
      changed(w); return w;
    });
    void engine.nudge(result.id);
    const note = trigger ? await deployNote(result, result.obligations.find(o => o.id === obligationId)) : null;
    return note ? { ...result, note } : result;
  });
  // 985.5 (reopen-is-an-agent-tool): a done or waived task back to waiting; an open one is left as it is.
  handle(rpc.reopenTaskRpc, async ({ workspaceId, obligationId }) => {
    await requireReady();
    const result = await store.mutate(state => {
      const w = findWorkspace(state, workspaceId);
      if (!w.enable_tracking || w.archived) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      if (reopenTask(w, { obligationId }).reopened) { syncTaskQuestions(w, Date.now()); changed(w); }
      return w;
    });
    void engine.nudge(result.id); return result;
  });
  // a-developer-can-retire-one-task (#633): one task waived, the rest untouched; the nudge only re-reads, nothing is sent for it.
  handle(rpc.waiveTaskRpc, async ({ workspaceId, obligationId, expectedRevision, reason }, context) => {
    // An agent's confirmed waive_task is the agent's; a click in the app is the developer's (shared/actor.ts).
    const by = actorBy(actorOf(context));
    await requireReady();
    const result = await store.mutate(state => {
      const w = findWorkspace(state, workspaceId);
      if (!w.enable_tracking || w.archived) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      waiveTask(w, { obligationId, expectedRevision, reason, by });
      syncTaskQuestions(w, Date.now());
      changed(w); return w;
    });
    void engine.nudge(result.id); return result;
  });
  handle(rpc.browserStatusRpc, async () => { await requireReady(); return browser.status(); });
  // Send to Paseo's setup card and Settings section (invariant 260): read on demand, never on a timer.
  // Paseo's own plugin install (what `paseo plugin install` runs): Send to Paseo's and Works well with's Install.
  const installPlugin = (from: string) => withDaemon(async c => {
    const d = c as unknown as { installPluginSource?: (i: { source: string }) => Promise<unknown>; installDirectoryPlugin?: (path: string) => Promise<unknown> };
    // A harness's stub is a directory (paseo plugin install <dir>); everyone else's is the npm package.
    if (from.startsWith("/") && d.installDirectoryPlugin) { await d.installDirectoryPlugin(from); return; }
    if (!d.installPluginSource) throw new Error("This Paseo can't install plugins for Follow-up.");
    await d.installPluginSource({ source: from });
  });
  const sendToPaseo = new SendToPaseoSetup({
    listPlugins: fresh => pluginList.read(fresh ? { fresh: true } : { maxAgeMs: SEND_CACHE_MS }) as Promise<readonly PluginRow[] | null>,
    invoke: (id, method, input) => withDaemon(c => c.invokePluginRpc(id, method, input)),
    install: source => installPlugin(installSource(source)),
    enable: id => withDaemon(async c => { const d = c as unknown as { enablePlugin?: (id: string) => Promise<unknown> }; if (!d.enablePlugin) throw new Error("This Paseo can't turn plugins on for Follow-up."); await d.enablePlugin(id); }),
    serverId: serverIdFrom(paseoHome),
    log: line => console.warn(`[follow-up] ${line}`),
  });
  // The Telegram channel (docs/channels.md): one poller, running only while a bot is connected.
  // A paired developer's messages: collected, voice transcribed on the dictation engine, delivered once (docs/channels.md#inbound).
  /**
   * A chat line's batch, through the message queue like any message from the developer: to the Assistant (started first
   * when it isn't running, then sent like the rest) or a workspace's agent. A key goes once, live or settled, whatever
   * agent (a recreated Assistant) and however long ago; every return waits for queue.json to hold it, so a failed write
   * keeps the batch in inbound.json (docs/channels.md#inbound, issue #998). Its images ride it under invariant 97; an
   * agent known not to take them gets the words, and the line tells the developer (invariant 1282).
   */
  const deliverLine = async (target: ChannelTarget, text: string, key: string, images: ImageRef[], at?: number, /** Whoever runs the app could have written it (shared/slack-line.ts). */ unproven = false): Promise<{ noImages: string } | void> => {
    if (target.kind === "agent") return handLine(target.agentId, text, key, images, false, at, unproven);
    const line = key.startsWith("slack:") ? "slack" as const : "telegram" as const, [{ chatOfKey }, { threadsOf }] = await Promise.all([import("./server/line-owed"), import("./shared/channel")]);
    // Kept first: whatever happens to the hand-over or the turn, it's answered or said (a-line-message-is-kept-until-answered).
    await (await lineOwed()).took({ key, line, chat: chatOfKey(key), thread: line === "slack" ? threadsOf(text).at(-1) ?? null : null, text, images });
    return handToAssistant(text, key, images, false, at, unproven);
  };
  /** One message to the Assistant, started first when it isn't running. A `notice` is Follow-up's, never the developer's words. */
  const handToAssistant = async (text: string, key: string, images: ImageRef[], notice = false, at?: number, unproven = false): Promise<{ noImages: string } | void> => {
    if (!overseer) throw new Error("The Assistant isn't ready yet.");
    // A line's message can be the first thing after a start, before any event brought Paseo's API: the worker's own connection has it too.
    const agentId = (await overseer.begin(api)).agentId!;
    return notice ? noticeToAssistant(agentId, text, key) : handLine(agentId, text, key, images, true, at, unproven);
  };
  const handLine = async (agentId: string, text: string, key: string, images: ImageRef[], assistant = false, /** When they wrote it. */ at?: number, unproven = false): Promise<{ noImages: string } | void> => {
    const agent = !images.length ? null : await gateway.directory.find(agentId).catch(() => null)
      ?? (assistant ? { provider: (await overseer!.agentInfo()).configured.provider } : null);
    const { batchFor } = await import("./server/line-images");
    const batch = batchFor(agent, text, images);
    // Never sent as theirs, and never in one envelope with a message that is: so it allows nothing (only-their-message-counts).
    // The message says so itself, also when it is kept and goes again (server/line-owed.ts).
    const nobodys = unproven || isUnproven(text), item = messageItem(agentId, batch.text, key, nobodys ? undefined : "developer", batch.images);
    await queue.enqueueOnce(key, { ...item, ...(nobodys ? { ref: { ...item.ref, alone: "1" } } : {}), ...(at ? { createdAt: new Date(at).toISOString() } : {}) });
    if (batch.noImages) return { noImages: batch.noImages };
  };
  // Built on first use (telegram-stays-off-start-up): a paired bot's first update, or saved inbound work at start. With
  // no bot, neither module loads and nothing is read.
  const telegramLog = (line: string) => console.warn(`[follow-up] ${line}`);
  const inboundFile = join(directory, "telegram", "inbound.json");
  let inboundKept: import("./server/telegram-inbound").TelegramInbound | null = null;
  let voicePoolKept: import("./server/telegram-voice").DecoderPool | null = null;
  let inboundMade: Promise<import("./server/telegram-inbound").TelegramInbound> | null = null;
  const telegramInbound = (): Promise<import("./server/telegram-inbound").TelegramInbound> => inboundMade ??= Promise.all([import("./server/telegram-inbound"), import("./server/telegram-voice")]).then(([{ TelegramInbound }, voice]) => {
    const voicePool = voicePoolKept = new voice.DecoderPool();
    const inbound = inboundKept = new TelegramInbound({
      directory: join(directory, "telegram"), log: telegramLog,
      bot: () => telegram.botId(),
      withApi: fn => telegram.withApi(api => fn(api)),
      // Every outgoing text: the token always cut out, the redaction rules while that setting is on (off by default).
      filter: (text, mode) => telegram.outgoing(text, mode),
      reactions: () => telegram.reactions(),
      transcribe: async fileId => {
        const done = await telegram.withApi(async api => voice.transcribeVoice(api.download((await api.getFile(fileId)).file_path ?? ""), { pool: voicePool, engine: voice.engineTranscriber(engineLink) }));
        if (!done) throw new Error("Telegram isn't connected.");
        return done;
      },
      images: { store: imageStore },
      deliver: deliverLine,
      targets: async query => {
        const names = new Map((await paseoWorkspaces()).map(w => [w.id, w.name]));
        const live = (await store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived && w.mainAgentId)
          .map(w => ({ agentId: w.mainAgentId!, label: names.get(w.id) || w.title || "Workspace" }));
        return query ? searchRows(live, c => [{ field: "name", text: c.label }], query) : live;
      },
      // Decisions sent here (a-decision-asked-on-telegram-is-answered-there): only once one was, never a read before.
      decide: {
        press: async (chatId, data) => data.startsWith("undo:") ? undoStarted(String(chatId), data.slice(5)) : decisionsMade ? (await telegramDecisions()).press(chatId, data) : null,
        claims: async (chatId, replyTo, text) => !!decisionsMade && (await telegramDecisions()).claims(chatId, replyTo, text),
        typed: async (chatId, replyTo, text) => (await telegramDecisions()).typed(chatId, replyTo, text),
      },
    });
    if (stopped) inbound.stop(); else void inbound.start();
    return inbound;
  });
  const telegram = new TelegramChannel({ mine: () => lockHeld, directory: join(directory, "telegram"), secretsDirectory: join(paseoHome, "secrets"), log: telegramLog,
    onMessage: async m => (await telegramInbound()).message(m), onPress: async p => (await telegramInbound()).press(p) });
  /** Undo under the line that says what started: null when it is done, for then the line itself says so. */
  const undoStarted = async (chat: string, dispatchId: string): Promise<string | null> => {
    if (!await handoffs?.pressedIn(chat, dispatchId)) return "That can't be undone from here. Look in Paseo.";
    return dispatcher.undo(dispatchId).then(() => null, error => String((error as Error)?.message ?? error).slice(0, 190));
  };
  /** Who says something on a line, for the Assistant when the developer replies to it (everything-goes-to-the-assistant). Null, or its own id: the Assistant. */
  const lineAuthor = async (agentId: string | null, title?: string | null): Promise<ChannelAuthor> => {
    if (!agentId || agentId === (overseer ? (await overseer.state()).agentId : null)) return { kind: "assistant" };
    const owner = (await store.snapshot()).workspaces.find(w => w.mainAgentId === agentId);
    const name = owner ? (await paseoWorkspaces()).find(w => w.id === owner.id)?.name || owner.title : null;
    return { kind: "agent", agentId, label: name || title || "Agent", ...(owner ? { workspace: owner.id } : {}) };
  };
  const workspaceName = async (workspaceId: string | null) => workspaceId === ASSISTANT_KEY ? "Assistant" : (workspaceId ? (await paseoWorkspaces()).find(w => w.id === workspaceId)?.name : null) || "The agent";
  // a-decision-asked-on-telegram-is-answered-there (docs/channels.md#decisions): a decision sent to Telegram with a
  // button per option; a press or a typed letter answers it as the card does. Built on the first decision sent, or at
  // start when decisions.json is there; until then nothing reads it.
  const decisionsFile = join(directory, "telegram", "decisions.json");
  /** "While I'm on Telegram" (the questions setting): the developer wrote there in the last half hour. */
  const TELEGRAM_PRESENT_MS = 30 * 60_000;
  /** an-ask-carries-what-it-points-at: the cards a decision may link; what a line can't send of them it names. */
  const decisionPrs = async (workspaceId: string) => (await store.snapshot()).workspaces.find(w => w.id === workspaceId)?.prs ?? [];
  /** A question as it is now, for what a press on a line shows of it (decisions-a-person-can-read). */
  const decisionNow = async (workspaceId: string, questionId: string) => questionHolders(await store.snapshot()).find(w => w.id === workspaceId)?.questions?.find(q => q.id === questionId) ?? null;
  const decisionCards = async (workspaceId: string) => (await cards.list(workspaceId)).cards.map(c => ({ id: c.id, title: c.title, pictures: cardMedia(c).some(m => !m.mime.startsWith("video/")) }));
  let decisionsMade: Promise<import("./server/telegram-decisions").TelegramDecisions> | null = null;
  const telegramDecisions = (): Promise<import("./server/telegram-decisions").TelegramDecisions> => decisionsMade ??= import("./server/telegram-decisions").then(({ TelegramDecisions }) => new TelegramDecisions({
    directory: join(directory, "telegram"), log: telegramLog,
    bot: () => telegram.botId(), shown: (text, plain) => telegram.outgoing(text, plain ? "plain" : "html"), question: decisionNow, longest: 4096, piece: 4096, // Telegram's most in one message
    send: async (route, text, key, agentId, buttons, pictures) => {
      const r = await (await telegramInbound()).reply(route.chatId, text, key, await lineAuthor(agentId), route.replyTo ?? null, buttons, pictures); // a decision goes only to a chat someone is paired in
      return r.sent && r.messageId !== null ? { id: r.messageId, pictures: r.pictures ?? 0, notes: r.notes ?? [], before: !!r.duplicate, read: r.read } : null;
    },
    edit: async (chatId, messageId, text, buttons) => (await telegramInbound()).edit(chatId, messageId, text, buttons), // a sent decision: someone is paired
    // Exactly as the card's send: the developer's answer, through the message queue to the agent that asked.
    answer: async (workspaceId, questionId, choice, words, shown) => { await engine.answer(workspaceId, questionId, choice, words, "send", DEVELOPER, [], undefined, undefined, shown); },
    name: workspaceName,
    cards: decisionCards, prs: decisionPrs,
    // Invariant 1077: the pictures on the cards the question points at (in its workspace), one album at most.
    pictures: async (workspaceId, q, room) => {
      if (!q.links?.some(l => l.card)) return { pictures: [], left: [] };
      const { askAlbum, loadPictures } = await import("./server/telegram-pictures");
      const { pictures, left } = askAlbum(q, (await cards.list(workspaceId)).cards, room);
      return { pictures: pictures.length ? await loadPictures(pictures, { root: null, cardFile: hash => cards.pictureFile(hash) }) : [], left };
    },
  }));
  const questionsBefore = store.onChanged;
  store.onChanged = async state => { await questionsBefore(state); if (decisionsMade) void decisionsMade.then(d => d.questionsChanged(questionHolders(state))).catch(error => telegramLog(`telegram: a decision's message couldn't be updated: ${String((error as Error)?.message ?? error).slice(0, 200)}`)); };
  // a-request-ends-where-it-started (docs/channels.md#answers-come-back): where a question was asked on Telegram, for a decision
  // an agent opens about it. Nothing asked there means nothing loads: no module, no read, no timer.
  let relayKept: import("./server/relay-return").RelayReturn | null = null;
  let relayMade: Promise<import("./server/relay-return").RelayReturn> | null = null;
  const telegramRelay = () => relayMade ??= import("./server/relay-return").then(({ RelayReturn }) => relayKept = new RelayReturn({
    directory: join(directory, "telegram"),
    route: async chat => {
      const bot = await telegram.botId(), paired = await telegram.chats();
      if (!bot || !paired.length) return null;
      const chatId = (await import("./server/telegram-people")).askersChat(chat, paired);
      return { chatId, bot, replyTo: chatId === null ? null : await (await telegramInbound()).lastMessage(chatId) }; // someone is paired
    },
  }));
  /** Whose chat a request was asked in on Telegram, as kept; null: several could have asked it, undefined: nothing kept. */
  const telegramAskedIn = async (id: string): Promise<number | null | undefined> => relayMade || existsSync(join(directory, "telegram", "relays.json")) ? (await telegramRelay()).chatOf(id) : undefined;
  relayChanged = async () => {
    const requests = await contextRequests.list();
    if (stopped || !requests.some(r => r.origin?.channel === "telegram")) return;
    await (await telegramRelay()).changed(requests);
  };
  // Where on Telegram a decision an agent opens belongs: the question it handles was asked there, or, with the questions
  // setting on, the developer wrote there in the last half hour. Neither: nothing read (zero work).
  const telegramAsked = async (agentId: string) => relayMade ? (await relayMade).routeFor(agentId, await contextRequests.list()) : null;
  const telegramOpen = async () => {
    if (!existsSync(inboundFile) || !await telegram.questions()) return null;
    const inbound = await telegramInbound(); // inbound.json is there: someone is paired
    const [bot, chatId, at] = [await telegram.botId(), await inbound.lastChat(), await inbound.lastAt()];
    return !bot || chatId === null || at === null || Date.now() - at > TELEGRAM_PRESENT_MS ? null : { chatId, bot };
  };

  // Only once this worker is the one (ready waits for the previous worker's lock): two workers must never read the
  // same updates or flush the same inbound.json. Saved inbound work resumes at start; otherwise inbound waits for an update.
  void ready.then(() => {
    if (stopped || loadError) return;
    if (existsSync(inboundFile)) void telegramInbound();
    if (existsSync(owedFile)) void lineOwed().then(owed => owed.start());
    if (existsSync(bundleFile)) void decisionBundle().then(b => b.start()).catch(() => undefined); // its own timer tries again
    if (existsSync(decisionsFile)) void telegramDecisions();
    telegram.start();
  }, () => undefined);
  /**
   * a-line-is-set-up-on-the-assistants-host: a new line is connected where the Assistant runs, so this worker takes no
   * token for one, pasted or in a file, while that is another host. A line it already has stays (its new token too).
   */
  const lineGoesHere = async (line: { status(): Promise<{ connected: boolean }> }) => {
    await fleet.known();
    if (oneHost() || (await line.status()).connected) return;
    throw new Error(`The Assistant runs on ${fleet.record()?.assistantLabel || "another host"}. Set this up there, in Follow-up's settings under Connections. Nothing was read or saved here.`);
  };
  handle(rpc.telegramStatusRpc, async () => telegram.status());
  // a-line-waits-for-the-lock: what changes or starts a line waits for this worker's lock; the status answers meanwhile.
  handle(rpc.telegramActRpc, async ({ action, secret_file, who, enable_redaction, enable_reactions, enable_questions, rules }) => {
    await requireReady();
    if (action === "connect") { if (!secret_file) throw new Error("Connect needs secret_file: the file Attach Secrets wrote for the bot token."); await lineGoesHere(telegram); return telegram.connect(secret_file); }
    if (action === "redaction") return telegram.setRedaction({ enable_redaction, rules });
    if (action === "reactions") { if (enable_reactions === undefined) throw new Error("Reactions needs enable_reactions: true or false."); return telegram.setReactions(enable_reactions); }
    if (action === "questions") { if (enable_questions === undefined) throw new Error("Questions needs enable_questions: true or false."); return telegram.setQuestions(enable_questions); }
    return action === "pair" ? telegram.pair() : action === "unpair" ? telegram.unpair(who) : telegram.disconnect();
  });
  /** A send that isn't one says how, before anything else is done (server/line-decision.ts). */
  const mustGo = async (...send: Parameters<typeof import("./server/line-decision").sendRefused>) => { const why = (await import("./server/line-decision")).sendRefused(...send); if (why) throw new Error(why); };
  /** The decisions a message puts to the developer, as they are now (buttons-under-the-assistants-message). Only the Assistant's: another agent's decision reaches the line through it. */
  const putDecisions = async (decisions: readonly { workspaceId: string; questionId: string; text?: string }[], by: ChannelAuthor) => {
    if (by.kind !== "assistant") throw new Error("Only the Assistant sends decisions here. Ask yours with ask_question: it reaches the developer, on this line too when they asked for the work there.");
    return Promise.all(decisions.map(async d => ({ ...d, question: await decisionNow(d.workspaceId, d.questionId) })));
  };
  /** The Assistant spoke on a line once anything went out, also when the rest of it failed. */
  const spokeIfSent = async <P extends { sent: boolean }>(put: Promise<P | null>, dry: boolean | undefined, spoke: () => void): Promise<P | null> => {
    const r = await put.catch(async error => { if (error instanceof (await import("./server/telegram-decisions")).PartlySent) spoke(); throw error; });
    if (r?.sent) spoke();
    return r;
  };
  /** What a send answers about its decisions: every message that goes with it, as the developer reads it; one that went out before is only named. */
  const wentOut = (put: import("./server/telegram-decisions").Put<unknown>, dry: boolean | undefined) => ({ sent: put.sent, ...(put.messages.length ? { messages: put.messages } : {}), ...(dry ? { dryRun: true as const } : {}), ...(put.duplicate ? { duplicate: put.duplicate } : {}), ...(put.before ? { before: put.before } : {}), ...(put.notSent ? { notSent: put.notSent } : {}) });
  // telegram_send (docs/channels.md#outbound): to a paired person (by name, else the only one; several
  // and no name: refused, a-line-answers-the-person-who-asked), once per key. A reply to it goes to the Assistant, with what it answers.
  handle(rpc.telegramTokenRpc, async ({ text }) => { await requireReady(); await lineGoesHere(telegram); return { paste: await telegram.paste(text), status: await telegram.status() }; });
  handle(rpc.telegramSendRpc, async ({ text, key, to, images, decisions, dry_run: dry }, context) => {
    await mustGo("telegram_send", { text, images, decisions });
    await requireReady(); // it builds inbound, whose files are the previous worker's until this one has the lock
    const paired = await telegram.chats();
    const { chatId } = (await import("./server/telegram-people")).personFor(to, paired);
    const inbound = await telegramInbound(); // someone is paired, so a bot is connected: inbound loads now if it hasn't
    const actor = actorOf(context);
    const by = await lineAuthor(actor.kind === "agent" ? actor.agentId : null, actor.kind === "agent" ? actor.title : null);
    if (decisions) {
      const items = await putDecisions(decisions, by), bot = await telegram.botId();
      if (!bot) throw new Error("Telegram isn't connected.");
      const put = await spokeIfSent((await telegramDecisions()).put({ chatId, bot }, (await overseer?.state())?.agentId ?? "", text ?? "", `${actorBy(actor)}:${key}:decisions`, items, { dry }), dry, () => { if (actor.kind === "agent") void owedKept?.spoke("telegram", String(chatId), null); });
      return put ? { messageId: put.id, ...wentOut(put, dry) } : { sent: false, messageId: null, filtered: true as const };
    }
    // Images (invariant 1077): a path in the sender's own folder (the Assistant has none: card pictures only), or a
    // card picture by its hash. One that can't be read is named in the note, never thrown.
    let pictures: OutPicture[] = [];
    if (images?.length) {
      const root = by.kind === "agent" ? (await context.paseo.agents.ref(by.agentId).refresh().catch(() => null))?.agent?.cwd ?? null : null;
      const { loadPictures } = await import("./server/telegram-pictures");
      pictures = await loadPictures(images, { root, cardFile: hash => cards.pictureFile(hash) });
    }
    const { asItWent, asReadThere } = await import("./server/telegram-pictures"), messages = dry ? await asReadThere((t, mode) => telegram.outgoing(t, mode), text, pictures) : null;
    if (dry) return messages ? { sent: false, messageId: null, dryRun: true as const, messages } : { sent: false, messageId: null, dryRun: true as const, filtered: true as const };
    const { read, ...went } = await inbound.reply(chatId, text ?? "", `${actorBy(actor)}:${key}`, by, null, [], pictures);
    // What really went. The same key again sent nothing now, so there is nothing to show (`duplicate` says so).
    const result = { ...went, ...(read ? { messages: asItWent({ ...went, read }) } : {}) };
    if (result.sent && actor.kind === "agent" && by.kind === "assistant") void owedKept?.spoke("telegram", String(chatId), null);
    return result; // its notes name every picture that didn't go (unreadable or refused), as the developer read them
  });

  // The Slack channel (docs/channels.md#slack): off by default (shared/features.mjs `slack`, invariant 1110). Off:
  // the module never loads and nothing of the line is read or connected. On: one Socket Mode connection while both
  // tokens are kept; its state lives in slack/ and only the line reads it.
  let slackKept: import("./server/slack").SlackChannel | null = null;
  let slackMade: Promise<import("./server/slack").SlackChannel> | null = null;
  const slackChannel = (): Promise<import("./server/slack").SlackChannel> => slackMade ??= import("./server/slack").then(({ SlackChannel, gitFirstName }) => slackKept = new SlackChannel({
    mine: () => lockHeld, directory: join(directory, "slack"), ownerDirectory: join(dirname(directory), "slack-line"), secretsDirectory: join(paseoHome, "secrets"), log: telegramLog,
    onMessage: async m => (await slackInbound()).message(m), onPress: async p => (await slackInbound()).press(p),
    ffmpeg: () => slackFfmpegReady(), suggestName: gitFirstName,
    onPaired: async m => (await slackInbound()).greet(m),
    dm: async () => await slackInboundKept?.dm() ?? null, // a status read never builds the inbound part
    call: (method, input, timeoutMs) => callPlugin(SLACK_PLUGIN, method, input, { timeoutMs }),
    onGap: async () => (await slackHandover()).connected(),
  }));
  // Voice clips (docs/channels.md#slack-voice): ffmpeg for AAC, checked on first need and kept; a decoder pool of the line's own.
  let slackFfmpegMade: Promise<import("./server/slack-voice").Ffmpeg> | null = null;
  const slackFfmpeg = () => slackFfmpegMade ??= import("./server/slack-voice").then(({ ffmpegRunner }) => ffmpegRunner({ bin: process.env.FOLLOW_UP_FFMPEG_BIN || "ffmpeg" }));
  // What a status reply says about ffmpeg: never waits on the check (null until it settles; Settings asks again).
  let slackFfmpegKnown: boolean | null = null, slackFfmpegAsked = false;
  const slackFfmpegReady = (): boolean | null => {
    if (!slackFfmpegAsked) { slackFfmpegAsked = true; void slackFfmpeg().then(f => f.available()).then(ok => { slackFfmpegKnown = ok; }, () => { slackFfmpegKnown = false; }); }
    return slackFfmpegKnown;
  };
  let slackVoicePool: import("./server/telegram-voice").DecoderPool | null = null;
  /** The line, already built (behind its switch): what the line's own parts use, never a way to build it. */
  const slackBuilt = () => { if (!slackKept) throw new Error("The Slack line isn't on."); return slackKept; };
  // The developer's DMs (docs/channels.md#slack-conversation): collected, delivered once through the message queue,
  // answered in the thread. Built on the line's first message or press, or at start when inbound.json is there.
  const slackInboundFile = join(directory, "slack", "inbound.json");
  let slackInboundKept: import("./server/slack-inbound").SlackInbound | null = null;
  let slackInboundMade: Promise<import("./server/slack-inbound").SlackInbound> | null = null;
  /** Bumped each time the switch turns the line off: a build that started before never starts after. */
  let slackGeneration = 0;
  const slackInbound = (): Promise<import("./server/slack-inbound").SlackInbound> => !slackKept ? Promise.reject(new Error("The Slack line isn't on.")) : slackInboundMade ??= (() => {
    const generation = slackGeneration;
    return import("./server/slack-inbound").then(async ({ SlackInbound }) => {
    const line = slackBuilt(); // the line exists: inbound is built only from it, or behind its switch
    const inbound = new SlackInbound({
      directory: join(directory, "slack"), log: telegramLog,
      app: () => line.appKey(),
      member: async () => (await line.developer())?.user ?? null,
      withApi: (fn, member) => line.withApi(fn, member),
      filter: text => line.outgoing(text),
      images: { store: imageStore, load: (url, max, signal) => line.image(url, max, signal) },
      // Only the developer's clips reach here (the one-user rule runs in SlackChannel.handle, before onMessage).
      transcribe: async (clip, signal) => {
        const [{ abortableEngine, transcribeClip, CLIP_MAX_BYTES }, voice] = await Promise.all([import("./server/slack-voice"), import("./server/telegram-voice")]);
        const pool = slackVoicePool ??= new voice.DecoderPool();
        return transcribeClip(line.download(clip, CLIP_MAX_BYTES, signal), { pool, engine: abortableEngine(voice.engineTranscriber(engineLink, "follow-up-slack", { signal }), signal), ffmpeg: await slackFfmpeg(), directory: join(directory, "slack") });
      },
      deliver: (text, key, images, at, unproven) => deliverLine({ kind: "assistant" }, text, key, images, at, unproven),
      decide: {
        press: async (dm, value) => value.startsWith("undo:") ? undoStarted(dm, value.slice(5)) : slackDecisionsMade ? (await slackDecisions()).press(dm, value) : null,
        claims: async (dm, threadTs, text) => !!slackDecisionsMade && (await slackDecisions()).claims(dm, threadTs, text),
        typed: async (dm, threadTs, text) => (await slackDecisions()).typed(dm, threadTs, text),
      },
    });
    // Turned off (or the worker stopping) while this was loading: it never starts, so nothing goes to the Assistant.
    if (stopped || generation !== slackGeneration) { inbound.stop(); throw new Error(featureOffMessage("slack")); }
    slackInboundKept = inbound;
    void inbound.start();
    return inbound;
    });
  })();
  // Decisions asked while handling a question from Slack go there with a button per option (decisions.json in slack/).
  type SlackAsk = import("./server/slack-asks").SlackAsk;
  const slackDecisionsFile = join(directory, "slack", "decisions.json");
  let slackDecisionsMade: Promise<import("./server/telegram-decisions").ChannelDecisions<string>> | null = null;
  const slackDecisions = (): Promise<import("./server/telegram-decisions").ChannelDecisions<string>> => slackDecisionsMade ??= Promise.all([import("./server/telegram-decisions"), import("./server/slack-text"), import("./server/slack-asks")]).then(([{ ChannelDecisions }, { slackText }, { slackAsks }]) => new ChannelDecisions<string>({
    directory: join(directory, "slack"), log: telegramLog, channel: "slack", text: slackText, cards: decisionCards, prs: decisionPrs,
    bot: async () => slackKept ? slackKept.appKey() : null, shown: async text => slackKept ? slackKept.outgoing(text) : null, question: decisionNow,
    // Posted in the request's thread: a reply there carries the thread's root.
    threadOf: (route, ts) => route.replyTo ?? ts,
    ...slackAsks({
      answersCount: () => slackBuilt().answersCount(), link: async id => { const server = await serverIdFrom(paseoHome)(); return id === ASSISTANT_KEY ? agentLink(server, (await overseer?.state())?.agentId) : workspaceLink(server, id); },
      reply: async (text, key, agentId, root, buttons, plain) => (await slackInbound()).reply(text, key, await lineAuthor(agentId), root, buttons, plain),
      edit: async (dm, ts, text, buttons) => (await slackInbound()).edit(dm, ts, text, buttons),
    }),
    newest: async root => (await slackInbound()).newest(root),
    answer: async (workspaceId, questionId, choice, words, shown) => { await engine.answer(workspaceId, questionId, choice, words, "send", DEVELOPER, [], undefined, undefined, shown); },
    name: workspaceName,
  }));
  const slackQuestionsBefore = store.onChanged;
  // Only while the line is on: off, the settled decisions stay saved and are updated when it is on again.
  store.onChanged = async state => { await slackQuestionsBefore(state); if (slackDecisionsMade && slackKept && !stopped) void gate("slack:run").then(on => on && slackDecisionsMade ? slackDecisionsMade.then(d => d.questionsChanged(questionHolders(state))) : undefined).catch(error => telegramLog(`slack: a decision's message couldn't be updated: ${String((error as Error)?.message ?? error).slice(0, 200)}`)); };
  // a-request-ends-where-it-started, for Slack: a decision an agent opens for a question asked there goes in its thread.
  let slackRelayKept: import("./server/relay-return").RelayReturn<string> | null = null;
  let slackRelayMade: Promise<import("./server/relay-return").RelayReturn<string>> | null = null;
  const slackRoute = async () => {
    const app = slackKept ? await slackKept.appKey() : null;
    const last = app ? await (await slackInbound()).lastMessage() : null;
    return app && last ? { chatId: last.dm, bot: app, replyTo: last.root } : null;
  };
  /** The relay (built on first need, again after a restart or a switch back on): it reads the routes it saved. */
  const slackRelay = () => slackRelayMade ??= import("./server/relay-return").then(({ RelayReturn }) => slackRelayKept = new RelayReturn<string>({
    directory: join(directory, "slack"), channel: "slack",
    route: slackRoute,
  }));
  /** Slack's part of a relay change: only with a request from Slack and the line on. */
  const slackRelayChanged = async () => {
    const requests = await contextRequests.list();
    if (stopped || !requests.some(r => r.origin?.channel === "slack") || !await gate("slack:run")) return;
    await answersChanged().catch(() => undefined);
    await (await slackRelay()).changed(requests);
  };
  const telegramRelayChanged = relayChanged;
  relayChanged = async () => {
    const [telegramDone] = await Promise.allSettled([telegramRelayChanged?.(), slackRelayChanged().catch(error => telegramLog(`slack: an answer couldn't go back: ${String((error as Error)?.message ?? error).slice(0, 200)}`))]);
    if (telegramDone.status === "rejected") throw telegramDone.reason;
  };
  const slackAsked = async (agentId: string) => {
    const requests = await contextRequests.list();
    return requests.some(r => r.origin?.channel === "slack") && await gate("slack:run") ? (await slackRelay()).routeFor(agentId, requests) : null;
  };
  /** Work handed over from a line (start_workspace): its decisions belong where the developer asked for it. */
  const handedOverFrom = async (workspaceId: string): Promise<{ line: ChannelId; route: BundleRoute } | null> => {
    const origin = await handoffs?.originOf(workspaceId);
    if (origin?.channel === "slack") {
      const route = await gate("slack:run") && existsSync(slackInboundFile) ? await slackRoute() : null;
      return route && { line: "slack", route: { ...route, replyTo: origin.thread ?? route.replyTo } };
    }
    // Whose message started it, kept with the handoff. With several people and nobody known, only the Assistant hears of it.
    const [bot, paired] = origin ? [await telegram.botId(), await telegram.chats()] : [null, []];
    return bot && paired.length ? { line: "telegram", route: { chatId: (await import("./server/telegram-people")).keptChat(origin!.chat, paired), bot } } : null;
  };
  // decisions-go-through-the-assistant: only what the developer asked for on a line, or every open one with Telegram's
  // questions setting on. The Assistant's own question needs no one to put it in words: it goes as it is.
  relayDecided = async (agentId, workspaceId, questions) => {
    if (stopped || !questions.length) return false;
    const at = async (line: ChannelId, route: Promise<BundleRoute | null>) => { const r = await route; return r && { line, route: r }; };
    const to = await at("telegram", telegramAsked(agentId)) ?? await at("slack", slackAsked(agentId)) ?? await handedOverFrom(workspaceId) ?? await at("telegram", telegramOpen());
    if (!to) return false;
    if (agentId === (await overseer?.state())?.agentId) for (const q of questions) await decisionDirect(to.line, to.route, agentId, workspaceId, q).catch(error => telegramLog(`${to.line}: a decision couldn't go out: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    else await (await decisionBundle()).add(questions.map(q => ({ ...to, agentId, workspaceId, questionId: q.id })));
    return true;
  };
  /**
   * A decision on the line itself, with its buttons: the Assistant's own question, or no Assistant to put it in words.
   * Throws when it can't go now. With several people on Telegram and nobody known to have asked, it stays in Needs you.
   */
  const decisionDirect = async (line: ChannelId, route: BundleRoute, agentId: string, workspaceId: string, q: DecisionRow, again?: boolean): Promise<void> => {
    if (line === "slack") { if (await gate("slack:run")) await (await slackDecisions()).forward({ ...route as { chatId: string; bot: string; replyTo?: string | null }, asks: [{ workspaceId, questionId: q.id }] } as SlackAsk, agentId, workspaceId, q as Question, again); }
    else if (await telegram.botId() === route.bot) {
      const chatId = (await import("./server/telegram-people")).askersChat(route.chatId, await telegram.chats());
      if (chatId !== null) await (await telegramDecisions()).forward({ chatId, bot: route.bot, replyTo: route.replyTo as number | null | undefined }, agentId, workspaceId, q as Question, again);
    }
  };
  // a-press-runs-its-plan: a card that came back goes where its last message is, whatever else that line forwards. One
  // that never went to a line stays in Paseo.
  relayAgain = async (agentId, workspaceId, questions) => {
    if (stopped) return;
    const lines = [
      ...existsSync(decisionsFile) ? [{ line: "telegram" as const, of: telegramDecisions }] : [],
      ...existsSync(slackDecisionsFile) && await gate("slack:run") ? [{ line: "slack" as const, of: slackDecisions }] : [],
    ];
    for (const q of questions) {
      const sent = await Promise.all(lines.map(async l => { const last = await (await l.of()).lastOf(workspaceId, q.id).catch(() => null); return last ? [{ ...last, line: l.line }] : []; }));
      const to = sent.flat().sort((a, b) => b.at - a.at)[0];
      // As it is by now: the chat's message never says more than the card.
      const now = to && questionHolders(await store.snapshot()).find(w => w.id === workspaceId)?.questions?.find(x => x.id === q.id);
      if (now) await decisionDirect(to.line, to.route, agentId, workspaceId, now, true).catch(error => telegramLog(`${to.line}: a card that came back couldn't go out: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    }
  };
  /** still-out-after-ten-minutes-it-goes-straight: what a notice for the Assistant carries, to the line itself. Once: the line's keys. */
  const goStraight = async ({ key, line, chat, thread, text }: { key: string; line: ChannelId; chat: string | null; thread: string | null; text: string }): Promise<Went> => {
    const { straightAnswer, straightDecisions } = await import("./shared/straight"), answer = straightAnswer(text);
    if (answer) {
      const by = await lineAuthor(answer.agentId); // a reply to it goes to the Assistant, naming whose words it answers
      const r = line === "slack" ? await (await slackInbound()).reply((await import("./server/slack-text")).slackText.straightAnswer(answer), `straight:${key}`, by, thread)
        : await (await telegramInbound()).reply(Number(chat), (await import("./server/telegram-text")).botText.straightAnswer(answer), `straight:${key}`, by); // their own chat: someone is paired
      return r.sent ? "sent" : "refused";
    }
    const holders = questionHolders(await store.snapshot()), bot = line === "slack" ? (await slackRoute())?.bot : await telegram.botId();
    if (!bot) throw new Error("The line isn't connected.");
    const went: Went[] = [];
    for (const d of straightDecisions(text)) {
      const q = holders.find(w => w.id === d.workspaceId)?.questions?.find(q => q.id === d.questionId);
      if (!q || q.answer || q.closed || deferredNow(q, Date.now())) continue;
      const by = q.askedBy ?? "";
      went.push(line === "slack" ? await (await slackDecisions()).straight({ chatId: chat!, bot, replyTo: d.thread ?? thread, asks: [d] } as SlackAsk, by, d.workspaceId, q) : await (await telegramDecisions()).straight({ chatId: Number(chat), bot }, by, d.workspaceId, q));
    }
    return went.includes("refused") ? "refused" : went.includes("sent") ? "sent" : "nothing"; // one of them that did go isn't put twice: `put` turns it down
  };
  // The app can move to the Slack plugin and back (docs/channels.md#slack-moved): loaded only once the plugin asks, or is there.
  let slackHandoverKept: import("./server/slack-handover").SlackHandover | null = null;
  const slackHandover = async (): Promise<import("./server/slack-handover").SlackHandover> => {
    const { SlackHandover } = await import("./server/slack-handover"), line = slackBuilt();
    return slackHandoverKept ??= new SlackHandover({ line, inbound: slackInbound, call: (plugin, method, input, timeoutMs) => callPlugin(plugin, method, input, { timeoutMs }), log: telegramLog });
  };
  /** Start or stop the line to match its switch: at start (once this worker is the one) and on every switch change. */
  let slackSyncing: Promise<void> = Promise.resolve();
  const slackSync = () => slackSyncing = slackSyncing.then(async () => {
    await ready; // the switch can turn on while the previous worker still has the line
    if (stopped || loadError) return;
    if (await gate("slack:run")) {
      (await slackChannel()).start();
      if (existsSync(slackInboundFile)) void slackInbound().catch(() => undefined); // turned off meanwhile: it never started
      if (existsSync(slackDecisionsFile)) void slackDecisions();
      void slackRelayChanged().catch(error => telegramLog(`slack: an answer couldn't go back: ${String((error as Error)?.message ?? error).slice(0, 200)}`)); // work left from before
      if (existsSync(join(dirname(directory), SLACK_PLUGIN))) void slackHandover().then(h => h.offer()).catch(() => undefined);
    } else if (slackKept) {
      // Off: everything the line built stops and is forgotten (a pending build never starts, the relay's timer ends).
      slackGeneration++;
      slackHandoverKept?.stop(); slackHandoverKept = null;
      slackInboundKept?.stop(); slackInboundKept = null; slackInboundMade = null;
      slackRelayKept?.stop(); slackRelayKept = null; slackRelayMade = null;
      const line = slackKept; slackKept = null; slackMade = null;
      await line.stop();
    }
  }).catch(error => telegramLog(`slack: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  void slackSync();
  /** The line, only while its switch is on: a call while off gets the switch's words and reads nothing. */
  const slackOn = async () => {
    if (!await gate("slack:run")) throw new Error(featureOffMessage("slack"));
    return (await slackChannel());
  };
  // The Slack plugin's calls. With the line off there is nothing to move, and nothing of it is loaded.
  handle(slackHandoverRpc, async input => { await requireReady(); if (await gate("slack:run")) { await slackOn(); return (await slackHandover()).answer(input); } return { has: false, app: null, team: null, given: null }; });
  handle(slackInRpc, async (input, context) => { if (actorOf(context).kind === "agent") throw new Error("Only the Slack plugin passes messages on."); await requireReady(); await slackOn(); return (await slackHandover()).passedOn(input); });
  handle(rpc.slackStatusRpc, async () => (await slackOn()).status());
  handle(rpc.slackActRpc, async ({ action, app_token_file, bot_token_file, user, name }) => {
    await requireReady(); const line = await slackOn();
    if (action === "connect") {
      if (!app_token_file || !bot_token_file) return line.connectAgain(); // only once the app was moved; else it says what connect needs
      await lineGoesHere(line);
      const status = await line.connect({ app_token_file, bot_token_file, ...(user ? { user } : {}) });
      line.start();
      return status;
    }
    if (action === "user") { if (!user) throw new Error("User needs user: the member id the line answers (in Slack: your profile, the menu, Copy member ID)."); return line.setUser(user); }
    if (action === "name") { if (name === undefined) throw new Error("Name needs name: the developer's name for the app, or \"\" for none."); return line.setName(name); }
    if (action === "code") return line.startCode();
    return line.disconnect();
  });
  // Settings' two boxes: the text goes to the line for this one call and is never logged or answered back.
  handle(rpc.slackTokenRpc, async ({ text, box }) => { await requireReady(); const line = await slackOn(); if (text !== null) await lineGoesHere(line); const paste = text === null ? (await line.forget(box), null) : await line.paste(text, box); line.start(); return { paste, status: await line.status() }; });
  // slack_send (docs/channels.md#slack-conversation): in the thread of the developer's newest DM, or the one
  // `thread` names, once per key. A reply there goes to the Assistant, with what it answers.
  handle(rpc.slackSendRpc, async ({ text, key, thread, decisions, dry_run: dry }, context) => {
    await requireReady(); const line = await slackOn(); await mustGo("slack_send", { text, decisions }); // as telegram_send: it builds inbound
    if (!(await line.status()).connected) throw new Error("Slack isn't connected. slack_act { action: \"connect\" } sets it up.");
    const actor = actorOf(context), inbound = await slackInbound();
    if (thread && !await inbound.knows(thread)) throw new Error(`No Slack thread ${thread} on this line. thread is the id in the message's "Slack thread" line; leave it out for the thread of their newest message.`);
    const by = await lineAuthor(actor.kind === "agent" ? actor.agentId : null, actor.kind === "agent" ? actor.title : null);
    if (decisions) {
      const items = await putDecisions(decisions, by), app = await line.appKey(), last = await inbound.lastMessage();
      if (!app || !last) throw new Error("The developer hasn't written to the Slack app yet: once they DM it, answers can go there.");
      const put = await spokeIfSent((await slackDecisions()).put({ chatId: last.dm, bot: app, replyTo: thread ?? last.root, asks: items } as SlackAsk, (await overseer?.state())?.agentId ?? "", text ?? "", `${actorBy(actor)}:${key}:decisions`, items, { dry }), dry, () => { if (actor.kind === "agent") void owedKept?.spoke("slack", last.dm, thread ?? null); });
      if (put && !await line.answersCount()) put.messages.push("(Without the buttons: answers in Slack don't count on this app yet, so each decision has a link to Paseo instead.)");
      return put ? { ts: put.id, ...wentOut(put, dry) } : { sent: false, ts: null, filtered: true as const };
    }
    const { slackText } = await import("./server/slack-text");
    if (dry) return { sent: false, ts: null, dryRun: true as const, messages: [slackText.read(await line.outgoing(text!))] };
    const { read, ...went } = await inbound.reply(text!, `${actorBy(actor)}:${key}`, by, thread), result = { ...went, ...(read ? { messages: [slackText.read(read.text)] } : {}) };
    if (result.sent && actor.kind === "agent" && by.kind === "assistant") void owedKept?.spoke("slack", await inbound.dm(), thread ?? null);
    return result;
  });
  handle(rpc.sendToPaseoRpc, async ({ fresh }) => sendToPaseo.view(!!fresh));
  handle(rpc.setUpSendToPaseoRpc, async ({ action }) => action === "install" ? sendToPaseo.install() : sendToPaseo.enable());
  // Works well with (shared/works-well.ts): read on demand, never on a timer; Install through Paseo's own plugin install.
  const listedPlugin = new ListedPlugin({ fetch: (url, init) => fetch(url, init), log: line => console.warn(`[follow-up] ${line}`) });
  const worksWell = new WorksWell({
    listPlugins: fresh => pluginList.read(fresh ? { fresh: true } : { maxAgeMs: WORKS_CACHE_MS }) as Promise<readonly PluginRow[] | null>,
    install: installPlugin, paseo: () => hostVersion(), listed: listedPlugin,
    log: line => console.warn(`[follow-up] ${line}`),
  });
  handle(rpc.worksWellRpc, async ({ fresh }) => worksWell.view(!!fresh));
  handle(rpc.installRecommendedRpc, async ({ pluginId }) => worksWell.install(pluginId));
  handle(rpc.browserExchangeRpc, async ({ clientId, ready: browserReady, acceptJobs, results, repositories }) => { await requireReady(); return { ...browser.exchange(clientId, browserReady, results, acceptJobs, repositories), repositories: browserRepositories(await store.snapshot()) }; });
  handle(rpc.prControlStatusRpc, async ({ workspaceId, prKey }) => { await requireReady(); return actions.status(workspaceId, prKey); });
  // GitHub off (works-without-github): GitHub's own actions answer in one line at once, without waiting on the worker.
  // works-without-github: a GitHub action answers from the last known state and never waits on a gh check before it
  // replies (an-ack-never-waits-on-the-disk); an unknown state goes on, and the action's own gate decides later.
  const githubOffNow = () => github.offNow();
  // A GitLab merge request never waits on GitHub's state (`repo` given: only a GitHub one is gated).
  const githubFirst = async (what: string, repo?: string) => { if (repo && forgeOf(repo) === "gitlab") return; const off = githubOffNow(); if (off) throw new GithubOffError(off, what); };
  handle(rpc.preparePrActionRpc, async ({ workspaceId, prKey, kind }) => { await githubFirst(kind === "merge" ? "Merging" : "Merge when ready", repoOfKey(prKey)); await requireReady(); return actions.prepare(workspaceId, prKey, kind); });
  handle(rpc.confirmPrActionRpc, async ({ planId, scope }) => { await githubFirst("Merging", actions.planRepo(planId) ?? undefined); await requireReady(); const result = await actions.confirm(planId, scope); void engine.nudge(); return result; });
  handle(rpc.checkPrActionRpc, async ({ workspaceId, actionId }) => { await requireReady(); return actions.check(workspaceId, actionId); });
  handle(rpc.requestReviewersRpc, async ({ workspaceId, prKey, reviewers, remember }) => {
    // Remember still saves while GitHub is off: the developer's choice, for when it's on.
    if (githubOffNow() && forgeOf(repoOfKey(prKey)) !== "gitlab") { if (reviewers && remember) await reviewerStore.save(repoOfKey(prKey), reviewers); await githubFirst("Adding reviewers"); }
    await requireReady();
    // "Remember these reviewers for <repo>" saves first: it's the developer's choice whatever GitHub answers.
    if (reviewers && remember) await reviewerStore.save(repoOfKey(prKey), reviewers);
    const result = await actions.requestReviewers(workspaceId, prKey, reviewers?.map(r => r.login)); void engine.nudge(workspaceId); return result;
  });
  // Rerun failed checks (invariant 476): the one server path, from the tracked PR's stored snapshot.
  handle(rpc.rerunChecksRpc, async ({ workspaceId, prKey }) => {
    await githubFirst("Rerunning checks", repoOfKey(prKey)); await requireReady();
    const result = await actions.rerunChecks(await actions.rerunTarget(workspaceId, prKey));
    // The next pass reads its checks at the running cadence (they're queued on GitHub now).
    if (result.state === "submitted") void engine.nudge(workspaceId);
    return result;
  });
  const reviewerSettings = async () => {
    const config = await reviewerStore.read();
    const seen = new Set(Object.keys(config.repos));
    for (const w of (await store.snapshot()).workspaces) for (const p of w.prs) seen.add(repoKey(p.repo));
    // Who was last asked per repository (invariant 395), so Home's Add reviewers names who the page names.
    return { config, lastAsked: lastAsked(), repos: [...seen].sort(), noReview: noReviewRepos(prWorkflow.current()), review: { ...configReviewRules(prWorkflow.current()), logins: [...reviewRules().logins] } };
  };
  const prWorkflowRepos = async () => {
    const repos = new Set((await reviewerSettings()).repos);
    for (const p of await gateway.directory.projects(60_000).catch(() => [])) { const repo = await gitProjectRepo({ kind: p.projectKind, key: p.projectKey, path: p.projectRootPath }); if (repo) repos.add(repoKey(repo)); }
    for (const repo of Object.keys(prWorkflow.current().repos)) repos.add(repo);
    return repos;
  };
  // Each repository's merge settings as GitHub reported them with its newest observed PR (no extra request).
  const repoMerges = async () => {
    const newest = new Map<string, { at: string; value: NonNullable<NonNullable<Workspace["prs"][number]["snapshot"]>["repoMerge"]> }>();
    for (const w of (await store.snapshot()).workspaces) for (const p of w.prs) {
      const s = p.snapshot; if (!s?.repoMerge) continue;
      const key = repoKey(p.repo); const seen = newest.get(key);
      if (!seen || s.observedAt > seen.at) newest.set(key, { at: s.observedAt, value: s.repoMerge });
    }
    return newest;
  };
  // Whether the developer can merge in each repository, from its newest fully read PR (Github.observe reads viewerPermission).
  const repoAccess = async () => {
    const newest = new Map<string, { at: string; canMerge: boolean }>();
    for (const w of (await store.snapshot()).workspaces) for (const p of w.prs) {
      const s = p.snapshot; if (!s?.complete) continue;
      const key = repoKey(p.repo); const seen = newest.get(key);
      if (!seen || s.observedAt > seen.at) newest.set(key, { at: s.observedAt, canMerge: !s.maintainersMerge });
    }
    return newest;
  };
  // The merge queue each repository resolved to on its newest read (invariant 829): a tracked PR's, else the page's.
  const repoQueues = async () => {
    const newest = new Map<string, { at: string; value: RepoQueue }>();
    for (const w of (await store.snapshot()).workspaces) for (const p of w.prs) {
      const s = p.snapshot; if (!s?.queue) continue;
      const key = repoKey(p.repo); const seen = newest.get(key);
      if (!seen || s.observedAt > seen.at) newest.set(key, { at: s.observedAt, value: s.queue });
    }
    for (const p of prInboxKept?.lastPrs() ?? []) if (p.queue && !newest.has(repoKey(p.repo))) newest.set(repoKey(p.repo), { at: "", value: p.queue });
    return newest;
  };
  const prWorkflowView = async (fresh = false) => {
    // Check again asks the repositories whose main takes pushes from an app only what merges there (invariant 1234).
    if (fresh) await settleWithin(Promise.allSettled([...await prWorkflowRepos()].filter(r => labelQueues.asked(r) || prWorkflow.queueSetting(r)?.kind === "label").map(r => labelQueues.detect(r, true))), 5_000);
    const [merges, access, queues] = await Promise.all([repoMerges(), repoAccess(), repoQueues()]); const view = await prWorkflow.view(await prWorkflowRepos(), fresh, repo => merges.get(repo)?.value ?? null, repo => access.get(repo)?.canMerge ?? null, repo => { const read = queues.get(repo)?.value; return read && read.from !== "setting" ? read : labelQueues.known(repo); }, repo => labelQueues.likely(repo), repo => labelQueues.others(repo));
    // What the last read said, never a new one: a repository Follow-up hasn't read yet has nothing to say.
    return { ...view, repos: view.repos.map(r => { const failing = r.deploy ? deployments.known(r.repo) : null; return failing ? { ...r, deployFailing: failing } : r; }) }; };
  handle(rpc.prWorkflowRpc, async ({ refresh }) => {
    await requireReady();
    const view = await prWorkflowView(!!refresh);
    if (refresh) prWorkflow.onChanged();
    return view;
  });
  handle(rpc.setPrWorkflowRpc, async (input, context) => {
    await requireReady();
    // One function applies a Settings control and a confirmed set_pr_workflow alike (shared/workflows.ts).
    await prWorkflow.mutate(config => saveWorkflow(config, input, reviewRules().logins, namesParts(context)));
    // A changed workflow changes readiness and merge: check the PRs again now rather than on the next poll.
    void engine.nudge();
    // A changed merge queue setting (invariant 829) shows at once: the stored snapshots of that repository's PRs take the
    // queue the rule now gives from what their last read found, and those PRs' next read is a full one (a probe can't
    // apply a setting). No extra tick: only the timer and Refresh tick (a-turn-end-never-reads-other-workspaces-prs).
    if (input.mergeQueue !== undefined && input.repo) {
      const key = repoKey(input.repo);
      const setting = prWorkflow.queueSetting(input.repo);
      if (needsCheck(setting)) labelQueues.want(input.repo);
      github.fullReadNext(key);
      await store.mutate(state => {
        for (const w of state.workspaces) for (const p of w.prs) {
          const snap = p.snapshot; if (!snap || repoKey(p.repo) !== key) continue;
          const queue = requeue(snap, setting, labelQueues.known(p.repo));
          if (JSON.stringify(queue) !== JSON.stringify(snap.queue)) p.snapshot = { ...snap, queue };
        }
      });
      prInboxKept?.queueChanged();
    }
    return prWorkflowView();
  });
  // PR statistics: reads load a repository's records for that read only; writes save stats.json behind the reply.
  handle(rpc.prStatsRpc, async input => { await requireReady(); return prStats.read(input); });
  // The repositories Follow-up knows from what it already holds (tracked PRs, workspaces, Shipping PRs), never a Paseo read:
  // Settings answers while Paseo or GitHub hang (an-ack-never-waits-on-the-disk's sibling, tests/rpc-ack.test.ts).
  const statsRepos = async () => new Set([...knownRepos(await store.snapshot()), ...Object.keys(prWorkflow.current().repos)]);
  handle(rpc.prStatsSettingsRpc, async ({ repo, estimate }) => { await requireReady(); return prStats.view(await statsRepos(), { repo, estimate }); });
  handle(rpc.setPrStatsRpc, async input => {
    await requireReady();
    const before = input.repo ? (await prStats.settings()).repos[input.repo] : undefined;
    await prStats.set(input);
    if (input.repo && input.enable === true && !before?.enable_stats) {
      // The first sync starts on this tick's hook; the estimate (1 point) is kept for the page's "~ N of M PRs".
      const repo = input.repo;
      void prStats.estimate(repo).then(e => prStats.noteEstimate(repo, e)).catch(() => undefined).finally(() => prStats.tick());
    }
    return prStats.view(await statsRepos());
  });
  // The Pull requests page (docs/prs.md#the-pull-requests-page). Loaded on its first ask or the worker's first warm
  // read (invariant 398); its switch is asked before every read, and off it never loads.
  let prInboxMade: Promise<import("./server/pr-inbox").PrInbox> | null = null;
  let avatarsMade: Promise<import("./server/avatars").Avatars> | null = null;
  // The page's read marks and sections land their last write at stop (made only once the page was used).
  const prInboxFile = { flush: async () => { await (await prInboxMade)?.flush(); await (await prReviewsMade)?.close(); } };
  // The screenshot harness's fake GitHub (FOLLOW_UP_GITHUB_API on loopback only) serves the signed description images
  // too, at /_signed/<host>/<path>, so the pane's thumbnails and the review's boxes render (docs/testing.md); a real host
  // fetches GitHub's signed link as always.
  const harnessImages = (): typeof fetch | undefined => {
    const base = process.env.FOLLOW_UP_GITHUB_API; if (!base) return undefined;
    let b: URL; try { b = new URL(base); } catch { return undefined; }
    if (b.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(b.hostname)) return undefined;
    return ((url: string | URL | Request, init?: RequestInit) => { const u = new URL(String(url)); return fetch(`${base.replace(/\/$/, "")}/_signed/${u.hostname}${u.pathname}`, init); }) as typeof fetch;
  };
  // Stack names in words (server/stack-names.ts): the page reads its file; the one call runs on the warm loop below.
  let stackNamesMade: Promise<import("./server/stack-names").StackNames> | null = null;
  const stackNames = () => stackNamesMade ??= import("./server/stack-names").then(({ StackNames, StackNamesStore }) => new StackNames({ store: new StackNamesStore(directory), jobs: aiJobs, role: () => agentSettings.role("about"), enabled: summariesOn }));
  const prInbox = () => prInboxMade ??= import("./server/pr-inbox").then(({ PrInbox }) => prInboxKept = new PrInbox({
    dir: directory, api: githubApi(), repoApi: githubApi(), on: () => gate("prs:read"), fetchImage: harnessImages(),
    // Unsent review comments (invariant 385): read only once the page reads, from the drafts file.
    reviews: { counts: async () => (await prReviews()).counts(), prune: async closed => (await prReviews()).prune(closed), pending: async () => (await prReviews()).held.pending() },
    // GitHub is listed while signed in. Never waits on gh (an-ack-never-waits-on-the-disk): the last-known answer,
    // unknown reads listable (invariant 7), and a first check starts in the background. A host with neither GitHub nor
    // a GitLab host isn't offered the page.
    reviewComments: repo => prWorkflow.reviewComments(repo),
    // The pane's Linked reads linked.json as it is (invariant 376): no Linear read of its own.
    linkedFile: () => linkedStore.read(),
    linearQueue: async () => await linearQueue?.snapshotIssues() ?? [],
    listable: () => { githubSetup().current().catch(() => undefined); return githubSetup().off() === null; },
    // Invariant 347: the GitLab hosts the developer works on are those of the repositories Follow-up follows (tracked
    // PRs and workspaces). The reader loads on the first list (invariant 335), so a GitHub-only host never loads it.
    gitlab: {
      hosts: async () => {
        const repos = (await store.snapshot()).workspaces.filter(w => !w.archived).flatMap(w => [w.repo ?? "", ...w.prs.map(p => p.repo)]);
        return [...new Set(repos.filter(r => r && forgeOf(r) === "gitlab").map(r => gitlabParts(r).host))].sort();
      },
      list: async (host, since) => { const m = await import("./server/gitlab"); return m.listMine(m.glabApi(), host, since); },
      description: async key => { const m = await import("./server/gitlab"); return m.mrDescription(m.glabApi(), key); },
      // Invariant 411: a description image that is the project's upload, read through the one GitLab module (its pace).
      image: async (host, api, max) => (await github.gitlabWriter()).bytesNow(host, api, max),
    },
    // Add reviewers' third source (invariant 395): who Follow-up last asked per repository, from the state it holds.
    lastAsked: () => lastAsked(),
    // Merged from the panel, Home, another workspace or GitHub itself: the page says so without a search of its own.
    mergedAt: async () => new Map((await store.snapshot()).workspaces.flatMap(w => w.prs.flatMap(p => p.snapshot?.state === "MERGED" ? [[mergedKey(p.key), Date.parse(p.snapshot.mergedAt ?? "") || Date.parse(p.snapshot.observedAt) || Date.now()] as const] : []))),
    workspaceOf: async key => (await store.snapshot()).workspaces.find(w => w.enable_tracking && !w.archived && w.prs.some(p => p.key === key))?.id ?? null,
    workspaceTitle: async id => (await store.snapshot()).workspaces.find(w => w.id === id)?.title ?? null,
    // The stack's name on the page (invariant 1003): only a name an agent registered, never discovery's branch default.
    stackTitles: async prs => (await stackNames()).of(prs),
    stackNameOf: async (id, key) => { const p = (await store.snapshot()).workspaces.find(w => w.id === id)?.prs.find(x => samePrKey(x.key, key)); return p && !p.discoveredFromSubmission ? p.stack : null; },
    // Send fix (invariant 397): the tracked PR's queued repair, and the send Send now and send_repairs make.
    repairOf: async (workspaceId, key) => { const w = (await store.snapshot()).workspaces.find(x => x.id === workspaceId); return w ? repairOf(w, key) : null; },
    // Add to repairs from the pane (invariant 222): the tracked PR's failing optional checks and the ones already added.
    optionalChecks: async (workspaceId, key) => {
      const p = (await store.snapshot()).workspaces.find(x => x.id === workspaceId)?.prs.find(x => x.key === key);
      const failed = p?.snapshot?.state === "OPEN" ? (p.snapshot.otherFailedChecks ?? []).slice(0, 50) : [];
      return failed.length ? { failed, added: (p!.repairChecks ?? []).filter(c => failed.includes(c)) } : null;
    },
    // A tracked PR's failed checks from its workspace's stored read: a GitLab row's only source of them (invariant 476).
    trackedChecks: async (workspaceId, key) => {
      const p = (await store.snapshot()).workspaces.find(x => x.id === workspaceId)?.prs.find(x => x.key === key);
      const s = p?.snapshot;
      if (!s || s.state !== "OPEN" || !s.head) return null;
      return { head: s.head, failed: [...s.failedChecks ?? [], ...s.otherFailedChecks ?? []].slice(0, 50), cancelled: (s.cancelledChecks ?? []).slice(0, 50) };
    },
    // Rerun failed checks (invariant 476): the page's row, pane, batch bar and pr_batch reach the same action.
    rerunChecks: t => actions.rerunChecks(t),
    // The page's merge queue per repository (invariant 829): the developer's setting, else what the read found, a
    // Graphite label only where the repository ships through Graphite.
    // Copy link copies Graphite's page where the repository ships through Graphite (Shipping PRs' workflow).
    shipsViaGraphite: async repo => await prWorkflow.workflow(repo).catch(() => "github") === "graphite",
    labelQueues: {
      known: repo => { const setting = prWorkflow.queueSetting(repo); return setting ? resolveQueue({ setting, graphite: false, found: labelQueues.known(repo) }) : labelQueues.known(repo); },
      want: repo => { const setting = prWorkflow.queueSetting(repo); if (!setting || needsCheck(setting)) labelQueues.want(repo); },
    },
    queueNext, queueReads, queueFixingOf: async (workspaceId, key) => { const w = (await store.snapshot()).workspaces.find(x => x.id === workspaceId); return !!w && queueFixing(w, key); },
    // Invariant 1234.3: only in a No review repository, and never a PR handed back.
    agentMayMerge: async key => { const p = (await store.snapshot()).workspaces.filter(w => !w.archived).flatMap(w => w.prs).find(x => samePrKey(x.key, key)); return mayLabel(p ?? { repo: repoOfKey(key) }); },
    queueFor: async (repo, found) => {
      const setting = prWorkflow.queueSetting(repo);
      if (setting) return resolveQueue({ setting, githubQueue: found.kind === "github", graphite: false, found: labelQueues.known(repo) });
      const shown = labelQueues.known(repo);
      if (shown && found.kind !== "github") return shown;
      if (found.from === "history" || found.from === "rules") return NO_QUEUE;
      if (found.kind !== "graphite") return found;
      return await prWorkflow.workflow(repo).catch(() => "github") === "graphite" ? found : NO_QUEUE;
    },
    sendFix: async workspaceId => {
      await requireReady();
      const w = findWorkspace(await store.snapshot(), workspaceId);
      const batchId = pendingRepair(w);
      if (!batchId) return { state: "failed" as const, result: "No repairs are waiting to send in this workspace." };
      const after = await engine.sendPending(workspaceId, batchId);
      const b = after.batches.find(x => x.id === batchId);
      // Queued for the main agent: it goes once the agent is free (invariant 56), as Send now's does.
      return { state: "submitted" as const, result: `${b ? sendItems(b.tasks) : "The fix"} on the way to ${after.mainAgentTitle?.trim() || "the main agent"}.` };
    },
    // Invariant 327: a tracked PR's merge, auto-merge and reviewers go through its workspace, so its panel, Home and
    // Needs you move with it; anything else goes through the page's own inventory, read fresh first.
    act: async (action, chain, heads, workspace, reviewers, base, by) => {
      const target = chain.at(-1)!;
      if (workspace && (action === "merge" || action === "auto_merge" || action === "auto_merge_off")) {
        // Merged already is what Merge asked for (merged-stays-merged), so the row says Merged, never "failed" with a Retry.
        const done = (e: unknown) => { if (action === "merge" && (e as Error)?.message === ALREADY_MERGED) return null; throw e; };
        const plan = await actions.prepare(workspace, target.key, action === "merge" ? "merge" : action === "auto_merge" ? "enable_mwr" : "disable_mwr").catch(done);
        if (!plan) return { state: "submitted" as const, result: alreadyMergedText(refOf(target.repo, target.number)), merge: "merged" as const, merged: [target.key] };
        const blocked = [...plan.blockers, ...plan.prs.flatMap(p => p.blockers.map(b => `${refOf(p.repo, p.number)}: ${b}`))];
        // Refused only because an earlier request is still unconfirmed: said as that (Check, never a blind Retry).
        if (blocked.length) return { state: plan.pending ? "uncertain" as const : "failed" as const, result: blocked[0]! };
        return actions.confirm(plan.id, action === "merge" && plan.prs.length > 1 ? "downstack" : "target", by);
      }
      if (workspace && action === "add_reviewers") return actions.requestReviewers(workspace, target.key, reviewers);
      // Retarget (invariant 1014) goes straight to the forge for a tracked PR too: its next read moves the workspace.
      return actions.inboxAct(action, chain, heads, reviewers, base, by);
    },
  }));
  // Invariant 398 (`the-pr-page-opens-on-its-last-list`): with the page on, the worker keeps its list warm every 10
  // minutes (BADGE_MS) whether or not the page was opened, so it opens on its last list at once; the first warm waits
  // PRS_WARM_DELAY_MS after start-up, outside the cold-start peak (the page reads its saved copy from disk meanwhile).
  // Off, nothing loads or reads. Background work: it waits while the governor holds background work (invariant 2).
  const PRS_WARM_MS = 10 * 60_000, PRS_WARM_DELAY_MS = 60_000;
  let prsWarmTimer: ReturnType<typeof setTimeout> | null = null;
  const warmPrs = async () => {
    if (!oneHost()) { /* the Assistant's host keeps the PR page warm (invariant 478) */ }
    else if (!stopped && !loadError && governor.allowsBackground() && await gate("prs:read")) await jobRuns().track("open-prs", async () => { const box = await prInbox(); await box.warm(); await (await stackNames()).run(box.lastPrs()).catch(() => undefined); }, () => Date.now() + PRS_WARM_MS).catch(() => undefined);
    else if (!governor.allowsBackground()) jobRuns().hold("open-prs", "memory", Date.now() + PRS_WARM_MS);
    if (!stopped) prsWarmTimer = setTimeout(() => void warmPrs(), PRS_WARM_MS);
  };
  void ready.then(() => { if (!stopped) prsWarmTimer = setTimeout(() => void warmPrs(), PRS_WARM_DELAY_MS); }, () => undefined);
  // A review written on a PR's description (invariants 384, 385): per-host drafts, sent as one GitHub review.
  let prReviewsMade: Promise<import("./server/pr-review").PrReviews> | null = null;
  const prReviews = () => prReviewsMade ??= import("./server/pr-review").then(async ({ PrReviews }) => {
    const repoApi = githubApi();
    return new PrReviews({ dir: directory, graphql: (repo, query, variables) => repoApi.graphql(repo, query, variables), settle: repo => repoApi.settle(repo), reviewComments: repo => prWorkflow.reviewComments(repo),
      kept: key => prInboxKept?.kept(key) ?? null, approved: key => { const p = prInboxKept?.lastPrs().find(x => prKeyOf(x.repo, x.number) === key); return p && p.yourReview?.state === "approved"; }, sent: (key, event) => prInboxKept?.reviewSent(key, event),
      pictures: async (key, comments, again) => (await (boxPicturesMade ??= import("./server/box-picture").then(m => new m.BoxPictures(repoApi))).catch(() => { boxPicturesMade = null; return null; }))?.on(key, comments, again) ?? [...comments],
      // Invariant 410: a GitLab review goes through the same GitLab module as every other GitLab write (one pace per
      // host), loaded on the first GitLab review only (invariant 335).
      gitlab: () => gitlabReviewMade ??= Promise.all([import("./server/gitlab-review"), github.gitlabWriter()]).then(([m, lab]) => new m.GitlabReview(lab)) });
  });
  // Reviews held for Undo by the worker before this one (`a-held-review-goes-once`): sent, or asked GitHub about, without
  // the page being opened. Nothing loads while none is waiting.
  void ready.then(async () => {
    if (stopped || loadError) return;
    // One that can't be read right now may hold some: `start` reads it again later.
    const held = await readFile(join(directory, "pr-review-held.json"), "utf8").catch(e => (e as NodeJS.ErrnoException).code === "ENOENT" ? "" : null);
    if ((held === null || /"state":"(held|sending)"/.test(held)) && !stopped) { await prInbox(); await (await prReviews()).held.start(); }
  }).catch(() => undefined);
  let gitlabReviewMade: Promise<import("./server/gitlab-review").GitlabReview> | null = null;
  let boxPicturesMade: Promise<import("./server/box-picture").BoxPictures> | null = null;
  let prInboxKept: import("./server/pr-inbox").PrInbox | null = null;
  let issueTriageMade: Promise<import("./server/issue-triage").IssueTriage> | null = null;
  handle(rpc.prInboxRpc, async ({ fresh, wait, settle }) => { await requireReady(); return (await prInbox()).read({ fresh, wait, settle }); });
  handle(rpc.prInboxBadgeRpc, async () => { await requireReady(); return (await prInbox()).badge(); });
  handle(rpc.prDetailRpc, async ({ key, after, filesAfter, head }) => { await requireReady(); const p = await prInbox(); return after ? { key, body: "", ...await p.threadsPage(key, after) } : filesAfter ? { key, body: "", images: {}, ...await p.filesPage(key, filesAfter) } : { ...await p.detail(key, { head }), review: await (await prReviews()).view(key) }; });
  handle(rpc.prReviewRpc, async ({ key, of }) => { await requireReady(); await prInbox(); return (await prReviews()).ask(key, of); });
  handle(rpc.prReviewPlanRpc, async (input, context) => { await requireReady(); await prInbox(); return (await prReviews()).plan(input, actorOf(context)); });
  handle(rpc.prReviewActRpc, async (input, context) => { await requireReady(); await prInbox(); return (await prReviews()).act(input, actorOf(context)); });
  handle(rpc.prChangedSinceRpc, async input => { await requireReady(); return { files: await (await prInbox()).changedSince(input) }; });
  handle(rpc.prLineNowRpc, async input => { await requireReady(); return { first: await (await prInbox()).lineNow(input) }; });
  handle(rpc.prLinesRpc, async ({ key, path, open }) => { await requireReady(); return (await prInbox()).lines(key, path, open); });
  handle(rpc.prViewedRpc, async ({ key, path, viewed }) => { await requireReady(); return (await prInbox()).viewed(key, path, viewed); });
  handle(rpc.prPatchRpc, async ({ key, path, also }) => { await requireReady(); const inbox = await prInbox(); return also ? inbox.severalPatches(key, [path, ...also]) : inbox.patch(key, path); });
  handle(rpc.prThreadPlanRpc, async ({ key, thread, action, body }, context) => { await requireReady(); return (await prInbox()).threadPlan(key, thread, action, body, actorOf(context)); });
  handle(rpc.prThreadRpc, async ({ key, thread, action, body }, context) => { await requireReady(); return { thread: await (await prInbox()).threadAct(key, thread, action, body, actorOf(context)) }; });
  handle(rpc.prImageRpc, async ({ url }) => (await prInbox()).image(url));
  // Faces (invariant 393): the worker reads each person's forge picture once into a bounded memory cache; null keeps initials.
  handle(rpc.avatarsRpc, async ({ keys }) => ({ avatars: await (avatarsMade ??= import("./server/avatars").then(({ Avatars }) => new Avatars({
    gitlabAvatarUrl: async (host, login) => {
      const m = await import("./server/gitlab");
      const users = await m.glabApi()(host, `users?username=${encodeURIComponent(login)}`);
      const url = Array.isArray(users) ? (users[0] as { avatar_url?: unknown } | undefined)?.avatar_url : null;
      return typeof url === "string" ? url : null;
    },
  }))).then(a => a.read(keys)) }));
  handle(rpc.prSeenRpc, async ({ key, updatedAt }) => (await prInbox()).markSeen(key, updatedAt));
  // Issue triage (the Pull requests page's Issues view, docs/prs.md#issues): read only while the view is on screen.
  const issueTriage = () => issueTriageMade ??= import("./server/issue-triage").then(({ IssueTriage }) => new IssueTriage({
    dir: directory, api: githubApi(),
    // Off by default; every read and write asks first (invariant 1012).
    on: () => gate("issues:read"),
    settings: async () => triageSettingsOf((await inboxSettings()).issue_triage),
    signedIn: () => { githubSetup().current().catch(() => undefined); return githubSetup().off() === null; },
    repos: async () => {
      const fromPrs = (prInboxKept?.lastPrs() ?? []).map(p => p.repo);
      const tracked = (await store.snapshot()).workspaces.filter(w => !w.archived).flatMap(w => [w.repo ?? "", ...w.prs.map(p => p.repo)]);
      return [...new Set([...fromPrs, ...tracked].filter(r => r && forgeOf(r) === "github"))].sort();
    },
    workspaceOf: async key => { const h = (await issueHolders()).get(key.toUpperCase()); return h ? { id: h.workspaceId, title: h.title } : null; },
  }));
  handle(rpc.issueTriageRpc, async ({ repo, fresh }) => {
    await requireReady();
    // Off: the view says so without loading the module or asking GitHub anything (invariant 1012).
    if (!await gate("issues:read")) return { off: true, settings: TRIAGE_DEFAULTS, repo: null, repos: [], queue: [], decided: [], at: null, reading: false, error: null, total: null };
    return (await issueTriage()).read(repo ?? null, !!fresh);
  });
  // decide_issue (planned, audited): the same path with by "agent"; off refuses before the worker module loads.
  handle(rpc.issueDecideRpc, async ({ undo, by, ...input }) => {
    await requireReady(); if (!await gate("issues:read")) throw new Error(featureOffMessage("issues"));
    const t = await issueTriage(); return undo ? t.undo(input) : t.decide({ ...input, by: by ?? "developer" });
  });
  handle(rpc.issueDecidePlanRpc, async input => {
    await requireReady(); if (!await gate("issues:read")) throw new Error(featureOffMessage("issues"));
    return (await issueTriage()).plan(input);
  });
  handle(rpc.prSectionsRpc, async () => (await prInbox()).sections());
  handle(rpc.setPrSectionsRpc, async input => (await prInbox()).setSections(input));
  handle(rpc.prBatchPlanRpc, async ({ action, keys, reviewers, by }) => { await requireReady(); return (await prInbox()).plan(action, keys, reviewers, by); });
  handle(rpc.prBatchRpc, async ({ action, keys, reviewers, card, ack, by, only }) => {
    await requireReady();
    // A press on one of the Assistant's cards: kept for its next turn with GitHub's answers (docs/assistant-cards.md).
    // Queued (ack), it is recorded once its writes ran, so the line never says "running"; refused PRs go with it.
    const record = (results: { key: string; state: string; result: string }[], refused: { key: string; why: string }[]) => {
      if (card && overseer) void overseer.recordCardClick({ card, at: new Date().toISOString(), action, keys, ...(reviewers?.length ? { reviewers } : {}), results: [...results.map(r => ({ key: r.key, state: r.state, result: r.result })), ...refused.map(r => ({ key: r.key, state: "refused", result: r.why }))] }).catch(() => undefined);
    };
    let refused: { key: string; why: string }[] = [];
    const out = await (await prInbox()).batch(action, keys, reviewers, { ack, ...(by ? { by } : {}), ...(only ? { only } : {}), ...(ack && card ? { onSettled: results => record(results, refused) } : {}) });
    refused = out.refused;
    if (!ack) record(out.results, out.refused);
    else if (!out.results.length) record([], out.refused);
    return out;
  });
  handle(rpc.reviewerSettingsRpc, async () => { await requireReady(); return reviewerSettings(); });
  handle(rpc.saveReviewersRpc, async ({ repo, reviewers }) => { await requireReady(); await reviewerStore.save(repo, reviewers); return reviewerSettings(); });
  handle(rpc.reviewerSuggestionsRpc, async ({ repo, labels }) => { const off = githubOffNow(); if (off) return { suggestions: [], error: labels ? githubOffText(off, "Listing labels") : `${githubOffText(off, "Suggesting reviewers")} Until then, type a login or org/team.` }; await requireReady(); return reviewerSuggestions.suggest(repo, labels); });

  const priorityStore = new PriorityStore(directory);
  // Paseo's workspace descriptors for the Overseer (name, project, branch), from the shared directory.
  let lastFreshDescriptors = 0;
  type Descriptor = { id: string; name?: string | null; title?: string | null; projectId?: string | null; projectDisplayName?: string | null; projectCustomName?: string | null; activityAt?: string | null; archivingAt?: string | null; labels?: string[] | null; background?: boolean | null; gitRuntime?: { currentBranch?: string | null } | null; githubRuntime?: { pullRequest?: { number?: number; title?: string } | null } | null };
  const paseoWorkspaces = async (fresh = false) => {
    // The shared directory: the Overseer's own tool calls may ask for a fresh read, at most every 10 s.
    if (fresh && Date.now() - lastFreshDescriptors > 10_000) { lastFreshDescriptors = Date.now(); gateway.directory.markDirty(); }
    const rows = (await gateway.directory.read()).workspaces as Descriptor[];
    // background-only-workspaces-never-list: a helper-only workspace is a background workspace here as on the client,
    // left out of the Assistant's lists unless the developer's Show background is on.
    const [helperIds, settings] = await Promise.all([helperOnlyNow(), inboxSettings()]);
    const helperOnly = new Set(helperIds);
    const showBackground = parseHomeView((settings as { home_view?: unknown }).home_view).show_background;
    return rows.filter(w => !w.archivingAt && (showBackground || !helperOnly.has(w.id))).map(w => ({ id: w.id, name: w.title || w.name || "Workspace", project: projectLabel(w), projectId: w.projectId ?? null, activityAt: w.activityAt ?? null,
      branch: w.gitRuntime?.currentBranch ?? null, pr: w.githubRuntime?.pullRequest?.title ? { number: w.githubRuntime.pullRequest.number ?? null, title: w.githubRuntime.pullRequest.title } : null,
      // Display's filters and Show background read these (shared/filters.ts, arrangeHome), as the client's lists do.
      labels: w.labels ?? [], background: !!w.background || helperOnly.has(w.id) }));
  };
  // Display's filters as the worker reads them: the saved home_view and each workspace's facts, from the directory's cached list.
  const filtersNow = async () => {
    const [settings, list] = await Promise.all([inboxSettings(), paseoWorkspaces()]);
    const byId = new Map(list.map(w => [w.id, w]));
    return { view: parseHomeView((settings as { home_view?: unknown }).home_view), facts: (id: string) => byId.get(id) };
  };
  const overseerOn = () => gate("overseer:run");
  handoffs = new Handoffs({
    directory,
    tell: (text, key, chat) => tellAssistant(text, key, async () => chat),
    link: async workspaceId => workspaceLink(await serverIdFrom(paseoHome)(), workspaceId),
    name: async workspaceId => (await paseoWorkspaces()).find(w => w.id === workspaceId)?.name ?? "",
    // the-start-is-said-where-they-asked: Follow-up's own line, with Undo.
    say: async (origin, { name, link, undo }, key) => {
      if (origin.channel === "slack") {
        if (!slackKept || !await gate("slack:run")) return null;
        const line = await slackInbound(), { slackText } = await import("./server/slack-text");
        const r = await line.reply(slackText.started(name, link), key, { kind: "assistant" }, origin.thread ?? null, await slackBuilt().answersCount().catch(() => false) ? [{ text: "Undo", data: `undo:${undo}` }] : []), dm = (await line.lastMessage())?.dm;
        return r.sent && r.ts && dm ? { chat: dm, message: r.ts } : null;
      }
      const chatId = (await import("./server/telegram-people")).askersChat(origin.chat, await telegram.chats());
      if (chatId === null) return null;
      const r = await (await telegramInbound()).reply(chatId, (await import("./server/telegram-text")).botText.started(name, link), key, { kind: "assistant" }, null, [[{ text: "Undo", data: `undo:${undo}` }]]); // the chat they asked in: someone is paired
      return r.sent && r.messageId ? { chat: String(chatId), message: String(r.messageId) } : null;
    },
    resay: async (origin, line, { name, kept }) => {
      if (origin.channel === "slack") await (await slackInbound()).edit(line.chat, line.message, (await import("./server/slack-text")).slackText.undone(name, kept));
      else await (await telegramInbound()).edit(Number(line.chat), Number(line.message), (await import("./server/telegram-text")).botText.undone(name, kept)); // a line that was sent: someone is paired
    },
    log: line => console.warn(`[follow-up] ${line}`),
  });
  const storedChats = hostAtLeast(STORED_CHATS_SINCE, () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  overseer = new Overseer({ directory, store, storedChats, ownIdeas: async () => { const s = await questionSettings.read(); return s.status === "ready" ? s.values.own_ideas : "ask"; }, launch: helperLaunch, inbox, handoffs, turnStart: id => turnsSeen.open(id) ? turnStartedAt.get(id) ?? null : null,
    fleet: { elsewhere: () => fleet.elsewhere(), merged: rows => fleet.merged(rows), hostOfAgent: id => fleet.hostOfAgent(id) as never, queue: (host, agentId, text, by) => fleet.queue(host, agentId, text, by), record: host => fleet.recordFor(host), queueDispatch: (host, input, text, start) => fleet.queueDispatch(host, input, text, start) }, titles: renameDaemon(withDaemon as never, () => gateway.directory.markDirty()), agentTitle: async id => (await api.agents.ref(id).refresh())?.agent.title ?? null, renameAgent: (agentId, name) => withDaemon(c => c.updateAgent(agentId, { name })), renameProject: async (projectId, name) => { if (await withDaemon(async c => { if (typeof c.renameProject !== "function") return false; await c.renameProject(projectId, name); return true; })) gateway.directory.markDirty(); }, enqueue: (agentId, text, messageId, by, from) => enqueueMessage(agentId, text, messageId, by, [], from),
    // A relayed request (shared/relay.ts): recorded as a Your-questions request of an agent that has context_reply
    // (an-ask-goes-only-to-an-agent-that-can-answer-it); the Assistant enqueues the relay with the request's id.
    relay: async ({ agentId, ask, origin }) => {
      const to = questionRecipient((await store.snapshot()).workspaces, { agentId }, null);
      if ("error" in to) return { refused: to.error };
      const { id } = (await contextRequests.ask({ workspaceId: to.workspaceId, agentId, cardKey: null, card: "", target: "agent", ask: ask.slice(0, 2000), via: "assistant", origin: origin && { channel: origin.channel, ...(origin.thread ? { thread: origin.thread } : {}) } }, "developer", to.agentId)).request;
      // Whose message it was stays in the line's own folder, on disk before the agent has the question.
      if (origin?.chat !== undefined) await (await telegramRelay()).bind(id, origin.chat === null ? null : Number(origin.chat)).catch(error => telegramLog(`telegram: who asked couldn't be saved: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
      return { id };
    },
    withdraw: id => contextRequests.withdraw(id, "follow-up"),
    asker: async (channel, prompt) => await (await lineOwed()).askedBy(channel, prompt) ?? ((await telegram.chats()).length > 1 ? null : undefined),
    sources: senderSources, priorities: priorityStore, workspaces: paseoWorkspaces, enabled: overseerOn, linearTeams: async () => knownTeams(await linkedStore.read()), linearReads: async (key, url) => !!await linearQueue?.serverOf(key, url), catalog: () => providerCatalog.read(), tight: async () => !governor.allowsBackground(),
    windowMs: async () => activeWindowMs(await store.snapshot()), agent: () => agentSettings.role("overseer"),
    // Compass's digest block (compass-without-the-overseer): built only with the digest, only when a note is live.
    filters: async () => filterOf((await filtersNow()).view)?.name ?? null,
    compass: async () => {
      const notes = await gate("compass:show") ? await compass?.digest() ?? [] : [];
      if (!notes.length) return [];
      const read = (await morningBrief?.planView().catch(() => null))?.read ?? null;
      const plan = read ? `This week's plan: ${read.title ?? "untitled"}, ${read.items} items${read.withoutIssue ? `, ${read.withoutIssue} without an issue` : ""}` : null;
      return plan ? [plan, ...notes] : notes;
    },
    // Harness override only (isolated test daemons): "provider/model" wins over Settings -> Agents.
    provider: process.env.FOLLOW_UP_OVERSEER_PROVIDER || undefined,
    // Starts the run and answers at once (a tool call shares the plugin RPC timeout); the current ranking comes along.
    rerank: async () => {
      if (!ranker) throw new Error("The ranker isn't ready yet.");
      const { started } = ranker.start({ trigger: "overseer" });
      const titles = new Map((await overseer!.workstreams()).map(w => [w.workspaceId, w.title]));
      const current = (await priorityStore.read()).filter(p => p.by === "ranker").slice(0, 5).map(p => ({ title: titles.get(p.workspaceId) ?? p.workspaceId, score: p.score, reason: p.reason }));
      return { started, current, next: `${started ? "Re-ranking started" : "A ranking is already running"}; it takes about a minute and Home updates by itself. Tell the developer that in one line, with the current top two or three if they asked what to work on.` };
    } });
  const overseerStatus = async () => {
    const [kept, info] = await Promise.all([overseer!.state(), overseer!.agentInfo(), fleet.known()]);
    // Another host has the Assistant (invariant 478): the one kept here was archived, so nothing opens it or asks it.
    const s = oneHost() ? kept : { ...kept, agentId: null, workspaceId: null, startedAt: null, error: null };
    // Labels from the last catalog Settings read (never fetched here: this is polled), so both surfaces say the same.
    const catalog = providerCatalog.peek();
    const runningModel = info.running?.model.replace(/^[^/]+\//, "") ?? "";
    const running = info.running ? { ...resolveRole(null, "overseer"), provider: info.running.provider, model: runningModel || null } : null;
    const model = running ? (runningModel ? roleSummary(running, labelsFor(running, catalog)) : `${providerName(running.provider, labelsFor(running, catalog).provider)} · Opus`) : null;
    const role = await agentSettings.role("overseer");
    const configured = roleSummary(role, labelsFor(role, catalog));
    return { enabled: await overseerOn(), agentId: s.agentId, workspaceId: s.workspaceId, startedAt: s.startedAt, generation: s.generation, error: s.error,
      model, restartWith: info.restart ? configured : null, configured, ...await store.snapshot().then(s => ({ asks: assistantAsks(s, Date.now()).map(withoutPlans), alerts: assistantAlerts(s, Date.now()) })) };
  };
  handle(rpc.overseerStatusRpc, async () => { await requireReady(); return overseerStatus(); });
  handle(rpc.overseerStartRpc, async (_input, { paseo }) => { await requireReady(); seen(); await overseer!.start(paseo); return overseerStatus(); });
  // The Overseer's ask goes straight to it (Overseer.ask, not the queue): its images are sent from memory, never stored.
  handle(rpc.overseerAskRpc, async ({ text, images }, context) => { await requireReady(); seen(); await overseer!.ask(context.paseo, text, images?.map(i => ({ data: i.data, mimeType: i.mimeType })), ledgerBy(actorOf(context))); return overseerStatus(); });
  // An attached image's thumbnail in agent text: a Paseo attachment path only, read-only (readAttachmentImage).
  handle(rpc.answerImageRpc, async ({ id, mimeType }) => imageStore.answerImage({ id, mimeType }));
  handle(rpc.attachmentImageRpc, async ({ src }) => readAttachmentImage(src, paseoHome));
  handle(rpc.imageSupportRpc, async ({ target }) => {
    await requireReady();
    const agentOf = (id: string | null | undefined) => id ? gateway.directory.cached(id) ?? null : null;
    if (target.kind === "reply") {
      const id = await replyReader(replyWorld, target.about);
      if (!id) return imageSupport(null);
      // Paseo can't say who it is: never a reason to hold the images back (unknown-is-not-off).
      try { return imageSupport(agentOf(id) ?? await withDaemon(client => gateway.directory.live(client, id))); } catch { return { ok: true, provider: null, reason: null }; }
    }
    if (target.kind === "provider") return imageSupport({ provider: target.provider });
    if (target.kind === "agent") return imageSupport(agentOf(target.agentId));
    if (target.kind === "workspace") {
      const w = (await store.snapshot()).workspaces.find(x => x.id === target.workspaceId);
      const main = agentOf(w?.mainAgentId) ?? ((await gateway.directory.read().catch(() => null))?.agents ?? []).map(r => r.agent).find(a => a.workspaceId === target.workspaceId && !a.archivedAt) ?? null;
      return imageSupport(main);
    }
    const s = await overseer!.state();
    const running = agentOf(s.agentId);
    if (running) return imageSupport(running);
    return imageSupport({ provider: (await overseer!.agentInfo()).configured.provider });
  });
  // Your questions and Catch up's More context: the question is recorded and answered at once, and goes through the
  // message queue (invariant 36) to an agent that has context_reply (an-ask-goes-only-to-an-agent-that-can-answer-it):
  // about a card, the card's workspace's main agent; a free question, the agent named (/ask's chat) or the main agent.
  // Asking may wake it: the developer asked, the one exception to never-wake (invariant 1).
  const askAgent = async (input: { workspaceId?: string | null; agentId?: string | null; cardKey?: string | null; card?: string; target?: "agent" | "overseer"; ask: string; via?: ContextVia; parentId?: string | null }, by: string, caller: string | null, images: ImageUpload[] | undefined) => {
    // The worker's own snapshot, never a daemon read (an-ack-never-waits).
    const state = await store.snapshot();
    let to: { agentId: string; workspaceId: string | null };
    if (input.cardKey) {
      const w = input.workspaceId ? state.workspaces.find(x => x.id === input.workspaceId) : undefined;
      const r = contextRecipient(w, caller);
      if ("error" in r) throw new Error(r.error);
      to = { agentId: r.agentId, workspaceId: input.workspaceId ?? null };
    } else {
      const r = questionRecipient(state.workspaces, input, caller);
      if ("error" in r) throw new Error(r.error);
      to = r;
    }
    const parent = input.parentId ? await contextRequests.get(input.parentId) : null;
    return withImages(images, async refs => {
      const out = await contextRequests.ask({ workspaceId: to.workspaceId, agentId: input.agentId ?? to.agentId, cardKey: input.cardKey ?? null, card: input.card ?? "", target: "agent", ask: input.ask,
        via: caller ? "tool" : input.via ?? (input.cardKey ? "more" : "field"), parentId: input.parentId ?? null }, by, to.agentId);
      if (out.fresh) enqueueMessage(to.agentId, out.request.cardKey ? agentContextPrompt(out.request) : agentQuestionPrompt(out.request, parent), out.request.id, by, refs);
      return out;
    });
  };
  handle(rpc.contextAskRpc, async (input, context) => {
    await requireReady();
    const actor = actorOf(context);
    const { images, ...ask } = input;
    const out = await askAgent(ask, actorBy(actor), actor.kind === "agent" ? actor.agentId : null, images);
    return input.target === "overseer" ? { ...out, note: "More context always asks the card's own main agent, which can answer on the card; the Assistant can't, so target is ignored." } : out;
  });
  // catch-up-says-what-it-sent: a note from Catch up goes straight to the card's own agent (noteRecipient: never the
  // Assistant or the Overseer in between), recorded first and sent through the queue (invariant 36), so the card's
  // footer, the More context panel and catch_up_deck can say it was sent. The developer's own words: agents message
  // each other with Paseo's send_agent_prompt.
  handle(rpc.catchUpNoteRpc, async (input, context) => {
    await requireReady();
    const actor = actorOf(context);
    if (actor.kind === "agent") throw new Error("A Catch up note is the developer's own; message an agent with send_agent_prompt instead.");
    const to = noteRecipient(input.agentId, id => { const a = gateway.directory.cached(id); return a ? a.workspaceId ?? null : undefined; }, null);
    if ("error" in to) throw new Error(to.error);
    return withImages(input.images, async refs => {
      const note = await contextRequests.sendNote({ workspaceId: input.workspaceId ?? to.workspaceId, agentId: to.agentId, cardKey: input.cardKey, words: input.text }, "developer");
      enqueueMessage(to.agentId, input.text, note.id, "developer", refs);
      return { note };
    });
  });
  // What happens to a question after it is asked (Your questions): every act is the developer's click or an agent's
  // confirmed question_action, by the same path; an agent's never reads the answer for the developer.
  handle(rpc.questionActionRpc, async ({ id, action, text, images }, context) => {
    await requireReady();
    const actor = actorOf(context);
    const by = actorBy(actor);
    const r = await contextRequests.get(id);
    if (!r) throw new Error(`No question ${id}. It may have expired (questions are kept 30 days).`);
    // Agents act on others, not themselves (invariant 4): the asked agent answers with context_reply, nothing more.
    if (actor.kind === "agent" && actor.agentId === r.askedOf) throw new Error("This question was asked of you: answer it with context_reply; what happens to it next is the developer's call.");
    // The developer's chat was on screen when a chat question's answer landed (client/chat-seen.tsx): read.
    if (action === "seen") {
      if (actor.kind === "agent") throw new Error("Only the developer's screen reads an answer as seen.");
      return { request: await contextRequests.seen(id) };
    }
    if (action === "read" || action === "done") return { request: await contextRequests.done(id, by) };
    if (action === "withdraw") {
      const request = await contextRequests.withdraw(id, by);
      // A message still queued is dropped; one already out stays (its answer, if any, is in the chat).
      if (r.askedOf) await queue.cancel(`message:${r.askedOf}:${id}`, "The question was withdrawn.").catch(() => undefined);
      return { request };
    }
    if (action === "reply") {
      if (!text) throw new Error("Reply needs text: the follow-up question.");
      if (r.state === "asking") throw new Error("This question is still asking; wait for its answer, or withdraw it.");
      const out = await askAgent({ workspaceId: r.workspaceId, agentId: r.askedOf, ask: text, via: r.via === "slash" ? "slash" : "field", parentId: r.id }, by, actor.kind === "agent" ? actor.agentId : null, images);
      const request = by === "developer" ? (await contextRequests.read(id)) ?? r : r;
      return { request, reply: out.request };
    }
    // Make a task: update_obligation's server path, owned by the agent that answered, the Q&A as its note.
    if (r.task) return { request: r, taskId: r.task.id };
    if (r.state === "asking" || r.state === "withdrawn") throw new Error("Make a task needs an answer first.");
    if (!r.workspaceId || !r.askedOf) throw new Error("This question has no workspace to hold a task.");
    const { title, note } = questionTask(r);
    const result = await store.mutate(state => {
      const w = state.workspaces.find(x => x.id === r.workspaceId && x.enable_tracking);
      if (!w) throw new Error("Follow-up no longer tracks this question's workspace, so it can't hold a task.");
      const obligation = updateObligation(w, { title, status: "pending", note, caller: r.askedOf!, new: true });
      syncTaskQuestions(w, Date.now());
      changed(w); return { workspaceId: w.id, taskId: obligation.id };
    });
    void engine.nudge(result.workspaceId);
    return { request: await contextRequests.tasked(id, result.taskId, by), taskId: result.taskId };
  });
  // Built when read (a-derived-view-is-built-when-read), from state the worker holds: no daemon request but the
  // directory's cached workspace list.
  handle(rpc.catchUpDeckRpc, async () => {
    await requireReady();
    const [state, list, paseoList, priorities, settings, context, notes] = await Promise.all([store.snapshot(), inbox.list(), paseoWorkspaces(), priorityStore.read(), inboxSettings(), contextRequests.list(), contextRequests.notes()]);
    const tracked = state.workspaces.filter(w => w.enable_tracking);
    const byId = new Map(tracked.map(w => [w.id, w]));
    const model = buildHome({ rows: list.rows, tracked, paseo: paseoList, now: Date.now(), sort: (settings as { home_sort?: SortMode }).home_sort, priorities, questions: context });
    // The deck Home deals (invariant 249): Display's arrangement, so under a filter only what it keeps, and how many wait outside.
    const view = parseHomeView((settings as { home_view?: unknown }).home_view);
    const byPaseo = new Map(paseoList.map(w => [w.id, w]));
    const arranged = arrangeHome(model, view, id => byPaseo.get(id));
    const unread = questionsByWorkspace(context);
    const cards = deckCards({ model: { groups: arranged.byGroup }, ...needsSource(list.rows, id => byId.get(id), Date.now(), id => unread.get(id)?.unread ?? []) });
    return { filter: filterOf(view), outsideFilter: arranged.outsideFilter, cards: cards.map(c => {
      const r = contextFor(context, { workspaceId: c.s.workspaceId, cardKey: c.key });
      return { key: c.key, kind: c.kind, workspaceId: c.s.workspaceId, agentId: c.s.agentId, title: c.s.title, line: c.s.line, questionId: c.questionId ?? null,
        item: c.item && "title" in c.item ? String((c.item as { title?: unknown }).title ?? "") || null : null, context: r ? { id: r.id, state: r.state, target: r.target } : null,
        sent: sentOnCard(notes, context, { workspaceId: c.s.workspaceId, cardKey: c.key }) };
    }) };
  });
  // The daily message (invariant 323): the file the row, the card and daily_message read; opened marks it host-wide.
  // An agent (daily_message) reads the headline and title as the app draws them (#884, invariant 904): the stored words
  // plus what waits on the developer now (`liveDay`, the pill's number from `needsNow`). The app reads the stored words
  // and adds its own count, every host's (invariant 402), where it draws them.
  handle(rpc.dailyMessageRpc, async (_input, context) => {
    await requireReady();
    const [file, clock] = await Promise.all([dailyMessageStore.read(), briefClock()]);
    const signal = daySignal(file.message, file.seenAt, Date.now(), clock.timeZone);
    const needs = actorOf(context).kind === "agent" && file.message ? await homeNeedsNow() : 0;
    return { message: file.message && liveDay(file.message, needs), signal: signal && { ...signal, line: withNeeds(signal.line, needs) }, seenAt: file.seenAt, timeZone: clock.timeZone, running: !!dailyMessages?.isRunning(), lastRegenAt: file.lastRegenAt };
  });
  // The Needs-you number the pill shows (useHomeCounts: Display's arrangement, raised issues in Needs you), built when read.
  const homeNeedsNow = async (): Promise<number> => {
    const [state, list, paseoList, priorities, settings, context, queue] = await Promise.all([store.snapshot(), inbox.list(), paseoWorkspaces(), priorityStore.read(), inboxSettings(), contextRequests.list(), nobodyOnIt().catch(() => undefined)]);
    // Read by the Assistant (daily_message), which may be answering from outside: the archive review isn't in it.
    const raised = raisedLeads(countedAlerts(await homeAlerts().catch(() => [])).filter(a => !isArchiveReview(a)), queue?.needs ?? []);
    const model = buildHome({ rows: list.rows, tracked: state.workspaces.filter(w => w.enable_tracking), paseo: paseoList, now: Date.now(), sort: (settings as { home_sort?: SortMode }).home_sort, priorities, questions: context, raised: raised.length });
    const byPaseo = new Map(paseoList.map(w => [w.id, w]));
    return needsNow(model, parseHomeView((settings as { home_view?: unknown }).home_view), id => byPaseo.get(id));
  };
  // The row's signal on the home feed: today's title, the dot, and whether a build runs (its key moves with each).
  const daySignalNow = async () => {
    const [file, clock] = await Promise.all([dailyMessageStore.read(), briefClock()]);
    const s = daySignal(file.message, file.seenAt, Date.now(), clock.timeZone);
    const running = !!dailyMessages?.isRunning();
    return s ? { ...s, running, key: `${file.message!.createdAt}|${file.seenAt ?? ""}|${running}` } : running ? { line: "", dot: false, running, key: "running" } : null;
  };
  handle(rpc.dailyMessageSeenRpc, async () => { await requireReady(); return dailyMessages!.seen(); });
  handle(rpc.regenerateDayRpc, async (_input, context) => { await requireReady(); return dailyMessages!.regenerate(actorOf(context).kind === "agent" ? "agent" : "developer"); });
  handle(rpc.contextListRpc, async ({ workspaceId, state, query }) => {
    const all = await contextRequests.list(workspaceId ? { workspaceId } : {});
    return { requests: state || query ? questionHistory(all, { filter: state, query }).reverse() : all };
  });
  // Paseo 0.17's own PR watch (subscribe_change_request): named only for PRs Follow-up can't see. No feature flag says
  // it's there; server_info's version does, read from the connection's last hello (no request).
  const hostVersion = async () => { try { return String(((await withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.())) as { version?: unknown } | null)?.version ?? ""); } catch { return ""; } };
  handle(rpc.waitForChecksRpc, async (input, { paseo }) => {
    if (!input.cancel) { const off = githubOffNow(); if (off) return githubOffChecksAnswer(off, input.prs); }
    await requireReady();
    return waitForChecksAnswer(input, {
      state: () => store.snapshot(), watches: checkWatches, nudge: id => engine.nudge(id), hostVersion, githubOff: () => github.off(),
      register: (repo, number) => handlers.get(rpc.registerPrRpc.name)!.run({ agentId: input.agentId, repo, number, stack: prKeyOf(repo, number) }, { paseo }) as Promise<unknown>,
    });
  });
  handle(rpc.tellMeWhenRpc, async (input, { paseo }) => {
    await requireReady();
    return tellMeWhenAnswer(input, {
      state: () => store.snapshot(), watches: checkWatches, nudge: id => engine.nudge(id), hostVersion, githubOff: () => github.off(),
      exists: (repo, number) => github.prExists(repo, number), onForgejo: repo => github.onForgejo(repo),
      cantSee: async repo => github.deployChecked(repo) ? deployments.problem(repo) : "no deploy check is set up for its repository",
      register: (repo, number) => handlers.get(rpc.registerPrRpc.name)!.run({ agentId: input.agentId, repo, number, stack: prKeyOf(repo, number) }, { paseo }) as Promise<unknown>,
    });
  });
  // note_question: only a tracked workspace's main agent or contributor has a board to put it on (questionRecipient's
  // rule, without the "never the caller": here the caller is the one asked).
  handle(rpc.noteQuestionRpc, async ({ agentId, question, answer }) => {
    await requireReady();
    const w = (await store.snapshot()).workspaces.find(x => x.enable_tracking && !x.archived && (x.mainAgentId === agentId || x.contributorAgentIds?.includes(agentId)));
    if (!w) throw new Error("Follow-up doesn't track this workspace, so there is no Your questions to put it on. Just answer in chat.");
    const { request, already } = await contextRequests.note({ workspaceId: w.id, agentId, question, ...(answer ? { answer } : {}) });
    // One call (note-question-takes-the-answer): with the answer it is settled now; without, the reply says how to hand it in.
    return request.state === "answered" && answer ? { requestId: request.id, already, answered: true } : { requestId: request.id, already, next: noteQuestionNext(request.id) };
  });
  handle(rpc.contextReplyRpc, async ({ agentId, requestId, text }) => {
    await requireReady();
    await contextRequests.reply(requestId, agentId, text);
    return { ok: true };
  });
  handle(rpc.overseerRestartRpc, async (_input, { paseo }) => { await requireReady(); seen(); await overseer!.restart(paseo); return overseerStatus(); });
  // The provider catalog for Settings -> Agents: read only when that screen asks, cached ten minutes.
  const providerCatalog = new ProviderCatalog(async () => {
    // Paseo discovers providers lazily: on the first read they're still loading, so wait a little for them.
    const snapshot = await api.providers.snapshot() as { entries?: { status?: string }[] };
    if (!snapshot.entries?.some(e => e.status === "loading")) return snapshot as Awaited<ReturnType<CatalogSource>>;
    return await api.providers.waitForReady({ timeoutMs: 8000 }).catch(() => snapshot) as Awaited<ReturnType<CatalogSource>>;
  });
  // A helper left on its default runs on a provider Paseo has (shared/job-rows.ts runnableRole): the last catalog read.
  // Reading a role never waits on Paseo (an-ack-never-waits-on-the-disk's rule for RPCs: overseer-status, Compass): with
  // no catalog yet it starts one read in the background (cached ten minutes) and keeps the default meanwhile. Never polled.
  agentSettings.catalog = async () => { const last = providerCatalog.peek(); if (!last) void providerCatalog.read().catch(() => undefined); return last; };
  // What the last session on each provider said it takes (Paseo 0.21+), for Settings -> Agents and agent_settings.
  const seenCapabilities = new SessionCapabilities(join(directory, "provider-capabilities.json"));
  /** A provider's name as Paseo's catalog shows it ("Pi"), from the last read; its id before one. */
  const providerLabel = (provider: string) => providerCatalog.peek()?.providers.find(p => p.id === provider)?.label ?? provider;
  // Providers whose last session got none of Follow-up's tools, with which switches Turn on can still flip in Paseo's config
  // (tools-turn-on-waits-for-a-person): one copy for Settings, Home's notice and agent_settings.
  const toolsOffRows = async () => { const now = await paseoConfig(); return seenCapabilities.toolsOff(providerLabel).map(r => ({ ...r, turnOn: turnOnTargets(r.why, now, r.provider) })); };
  const agentSettingsView = async (catalog: boolean, fresh = false): Promise<AgentSettingsView> => {
    // The catalog first, so the roles show what runs (a default on a provider Paseo lacks moves: runnableRole).
    const cat = catalog ? await providerCatalog.read(fresh) : null;
    const [{ invalid }, roles] = await Promise.all([agentSettings.load(), agentSettings.all()]);
    // Which providers read Follow-up's instructions from a tool: what their last session said (Paseo 0.21+), else
    // Paseo's config (a generic ACP agent has the developer's own id). And what their Paseo tool policy blocks.
    const config = cat ? await paseoConfig() as Parameters<typeof isAcp>[1] : null;
    const shown = cat ? { ...cat, providers: cat.providers.map(p => ({ ...p, ...seenCapabilities.row(p.id, config), base: baseProvider(p.id) })) } : null;
    // The same lines Settings draws under the rows, for the agent_settings tool (agent parity).
    const notes = shown ? providerNotes(shown.providers, roles.about.provider) : undefined;
    // Providers whose last session got none of Follow-up's tools, with why: Home's notice, and agents (agent parity).
    // Turn on: which of each row's switches are still off in Paseo's config (tools-turn-on-waits-for-a-person).
    const toolsOff = await toolsOffRows();
    return { notes, toolsOff, roles: Object.values(roles).map(r => ({ ...r, summary: roleSummary(r, labelsFor(r, cat)) })), invalid, catalog: shown, wait: await currentWait(), outsideRuns: await outsideRuns.status(), agentMessagesPerHour: await agentSettings.agentMessagesPerHour(), landedCloses: { ...await agentSettings.landedCloseSettings(), log: landedCloses.logPath }, turnDispositions: { ...await agentSettings.turnDispositionSettings(), log: join(directory, "turn-dispositions.jsonl") }, taskUpdates: { ...await agentSettings.taskUpdateSettings(), log: taskUpdates.logPath }, parkedWakes: { ...await agentSettings.parkedWakeSettings(), log: waitWakes.logPath }, outdatedAsks: { ...await agentSettings.outdatedAskSettings(), log: outdatedAsks.logPath } };
  };
  // What's new and Settings -> General. Follow-up's own install comes from Paseo's plugin list, read once per worker.
  const versions = new VersionsStore(directory);
  const updatesStore = new UpdatesStore(directory);
  let self: Promise<SelfInstall & { name: string | null; notes: ReleaseNote[]; releases: string | null }> | null = null;
  // An installer that stopped between Paseo's remove and its end (invariant 468): the settings it kept go back.
  void finishSwitch(directory, join(paseoHome, "plugin-settings", PLUGIN_ID)).catch(() => undefined);
  const selfInstall = () => self ??= pluginList.read().then(rows => describeSelf((rows ?? []) as unknown as Parameters<typeof describeSelf>[0])).then(async row => {
    const pkg = row.path ? await readPackage(row.path) : { version: null, name: null, notes: [], releases: null };
    const version = pkg.version ?? row.version;
    if (!version) throw new Error("Paseo's plugin list doesn't show Follow-up's version yet.");
    // Fresh or existing comes from setup's own record, decided once before anything else wrote state.
    const existing = await onboarding.init().then(f => f.install === "existing", () => true);
    await versions.started(version, existing).catch(() => undefined);
    return { ...row, version, name: pkg.name, notes: pkg.notes, releases: pkg.releases };
  }).catch(error => { self = null; throw error; });
  // Record the version at start (in the background), so "Updated to X 2h ago" counts from the reload, not first view.
  // Asked before the lock was held, the version read then wasn't recorded: `started` does nothing the second time.
  void ready.then(async () => { const { version } = await selfInstall(); await versions.started(version, (await onboarding.init()).install === "existing"); }).catch(() => undefined);
  const releaseNotesView = async (): Promise<ReleaseNotesView> => {
    const [me, file, updates] = await Promise.all([selfInstall(), versions.read(), updatesStore.read()]);
    return demoOverride(directory, "release-notes", releaseNotesViewSchema, { version: me.version, name: me.name ?? PLUGIN_NAME, installKind: me.installKind, previous: file.previous ?? null, updatedAt: file.startedAt ?? null, hostSeen: file.hostSeen ?? null, enable_whats_new: updates.enable_whats_new !== false, notes: me.notes, releases: me.releases });
  };
  handle(rpc.releaseNotesRpc, async ({ start }) => { const view = await releaseNotesView(); return start ? { ...view, notes: versionsOnly(view.notes) } : view; });
  handle(rpc.whatsNewSeenRpc, async ({ version }) => { await versions.seen(version); return releaseNotesView(); });
  // Settings -> General: see server/updater.ts. The registry snapshot lives in registry.json; installs run detached.
  // A copy from Paseo's plugin list asks that list; one that is on npm for now still does (server/catalog-home.ts).
  const catalogOf = async () => { const me = await selfInstall(); if (me.installKind === "registry") return me.registry ?? null; const home = me.installKind === "npm" ? await readCatalogHome(directory) : null; return home?.version === me.version ? home.registry : null; };
  const registry = new RegistryChecker({ packageName: "paseo-follow-up", fetch: (url, init) => fetch(url, init), source: catalogOf,
    load: () => readFile(join(directory, "registry.json"), "utf8").then(t => JSON.parse(t) as RegistrySnapshot, () => null),
    save: snap => writeFileAtomic(join(directory, "registry.json"), JSON.stringify(snap)) });
  const watchdogLock = join(directory, "update-watchdog.lock");
  // Only the isolated update harness sets this: short quiet window and probation, so a rollback shows in minutes.
  const fastUpdates = process.env.FOLLOW_UP_UPDATES_FAST === "1";
  const lockAlive = async (path: string) => {
    const lock = await readFile(path, "utf8").then(t => JSON.parse(t) as { pid?: number }, () => null);
    if (!lock?.pid) return false;
    try { process.kill(lock.pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  };
  const installerAlive = () => lockAlive(watchdogLock);
  const busyNow = async (fresh: boolean) => {
    const busy: Busy[] = [];
    const rows = await gateway.directory.read(fresh ? { fresh: "agents" } : {});
    const agents = busyAgents(allAgents(rows).map(({ agent }) => ({ status: agent.status, archivedAt: agent.archivedAt, hasFollowTools: true })));
    if (agents) busy.push({ kind: "agent", count: agents });
    if (ranker?.isRunning()) busy.push({ kind: "ranker" });
    else if (aiJobs.active > 0) busy.push({ kind: "about" });
    const state = await store.snapshot();
    const prActions = state.workspaces.reduce((n, w) => n + w.prActions.filter(a => a.state === "sending").length, 0);
    const repairs = state.workspaces.reduce((n, w) => n + w.batches.filter(b => b.state === "sending").length, 0);
    if (prActions) busy.push({ kind: "pr-action", count: prActions });
    if (repairs) busy.push({ kind: "repair", count: repairs });
    return busy;
  };
  const watchdogTiming = fastUpdates ? { timing: { probationMs: 60_000, loadTimeoutMs: 45_000, watchEveryMs: 5_000 } } : {};
  /** Writes the installer and starts it detached, with its job in the environment, never on the command line. */
  const startWatchdog = async (job: Record<string, unknown>, to: string) => {
    const script = join(directory, "update-watchdog.mjs");
    await writeFile(script, watchdogSource, { mode: 0o600 });
    const env = { ...process.env, FOLLOW_UP_UPDATE_JOB: JSON.stringify({ ...job, directory, clientEntry: clientEntry(), daemon: await daemonOptions(), auth: { home: paseoHome }, ...watchdogTiming }) };
    const child = spawn(process.execPath, [script], { detached: true, stdio: "ignore", env });
    child.unref();
    await writeFile(watchdogLock, JSON.stringify({ pid: child.pid, to }), { mode: 0o600 });
  };
  const updater = new Updater({
    directory, read: () => updatesStore.read(), write: next => updatesStore.write(next), check: () => updatesStore.check(), self: () => selfInstall(), registry,
    home: { read: () => readCatalogHome(directory), drop: () => dropCatalogHome(directory), follow: me => followCatalog(directory, me) },
    changelog: (tarball, integrity) => tarballChangelog({ fetch: (url, init) => fetch(url, init), tarball, integrity }),
    provenance: version => checkProvenance({ fetch: (url, init) => fetch(url, init), registry: registryUrl(), name: "paseo-follow-up", version }),
    busy: busyNow,
    installerAlive,
    onChecked: r => r.ok ? jobRuns().ok("updates", r.nextAt) : jobRuns().fail("updates", r.error, r.nextAt),
    spawn: async job => {
      if (await installerAlive()) return false;
      // A copy from Paseo's plugin list may be reinstalled (invariant 468): the installer needs the package, npm's address
      // (to compare the old version's file before going back) and where its settings live.
      const switching = job.registry !== undefined ? { packageName: "paseo-follow-up", settingsRoot: join(paseoHome, "plugin-settings"), npmRegistry: registryUrl() } : {};
      await startWatchdog({ ...job, ...switching, pluginId: (await selfInstall()).id ?? PLUGIN_ID }, job.to);
      return true;
    },
    log: message => console.warn(message),
    timing: fastUpdates ? { quietMs: 90_000, probationMs: 60_000 } : undefined,
  });
  // 2.0's one-time move from 1.x's plugin id (server/plugin-move.ts; the move itself runs in update-watchdog.mjs).
  const pluginMove = new PluginMove({
    directory, self: () => selfInstall(), busy: busyNow,
    // A 1.x installer (#61) on probation for this version holds the old directory's lock; moving now would look to it
    // like Follow-up vanished, and it would roll back.
    installerAlive: async () => await installerAlive() || await lockAlive(join(dataDirs(paseoHome).legacy, "update-watchdog.lock")),
    spawn: async job => {
      if (await installerAlive()) return false;
      await startWatchdog({ kind: "move", ...job, packageName: "paseo-follow-up", settingsRoot: join(paseoHome, "plugin-settings") }, job.version);
      return true;
    },
    quietMs: fastUpdates ? 90_000 : undefined,
  });
  // A worker that couldn't start never moves: under probation it is rolled back, and a later good start moves.
  const evaluateMove = () => stopped || loadError ? Promise.resolve() : pluginMove.evaluate().catch(() => undefined);
  // the-hosts-card-updates-every-host-to-one-version (invariant 493): what the app last saw of every host, for
  // updates_status's `hosts` and the card's "when last seen"; null with one host.
  const hostsSeen = new HostsSeenStore(directory); hostsSeen.persist.health = writeHealth;
  void hostsSeen.load();
  const updatesView = async (): Promise<UpdatesView> => demoOverride(directory, "updates", updatesViewSchema, { ...await updater.view(), move: await pluginMove.view().catch(() => null), hosts: await hostsSeen.read().catch(() => null) });
  // The new worker reports in for the installer's probation once it is ready, with the reason if it couldn't start.
  void ready.then(async () => {
    const me = await selfInstall();
    const fields = { version: me.version, at: Date.now(), error: loadError ? String(loadError).slice(0, 300) : null };
    const beat = JSON.stringify(fields);
    await writeHeartbeat(join(directory, "heartbeat.json"), fields);
    // A 1.x installer on probation reads the old directory's heartbeat; can go in the release after 2.0.0.
    try { writeLegacyHeartbeat(paseoHome, beat); } catch { /* no 1.x directory, or not writable: nothing watches it */ }
    if (!stopped) await updater.start();
    await evaluateMove();
  }).catch(() => undefined);
  handle(rpc.updatesRpc, async ({ check }) => {
    if (check) await updater.check(check).catch(() => undefined);
    return updatesView();
  });
  handle(rpc.setUpdatesRpc, async ({ mode, channel, enable_whats_new, reviewed_only }) => {
    if (channel === "beta" && await catalogOf()) throw new Error("This copy follows Paseo's plugin list, which has no betas. Move it to npm first (Settings → General, or install_update with npm: true).");
    if (reviewed_only) await updater.reviewedOnly();
    await updater.setSettings({ mode, channel, enable_whats_new }); return updatesView();
  });
  handle(rpc.hostsSeenRpc, async input => { await hostsSeen.set(input); return { ok: true }; });
  handle(rpc.installUpdateRpc, async ({ version, anyway, npm }) => {
    if (npm) await updater.moveToNpm();
    else if (version) await updater.install(version, !!anyway);
    else throw new Error("Say which version to install.");
    return updatesView();
  });
  handle(rpc.retryMoveRpc, async () => { await pluginMove.retry(); return updatesView(); });
  handle(rpc.dismissUpdateNoticeRpc, async ({ id }) => { await updater.dismiss(id); return updatesView(); });
  handle(rpc.agentSettingsRpc, async ({ catalog, fresh }, context) => {
    await requireReady(); seen();
    const view = await agentSettingsView(!!catalog, !!fresh);
    // The rows show how a role runs here; a tool's dry run also needs what is saved for it (server/saved-parts.ts).
    return namesParts(context) ? { ...view, saved: (await agentSettings.load()).file.roles } : view;
  });
  handle(rpc.setAgentSettingRpc, async ({ role, entry, agent_messages_per_hour: perHour, landed_closes: landedChange, turn_dispositions: dispositionChange, task_updates: updateChange, parked_wakes: wakeChange, outdated_asks: outdatedChange }, context) => {
    await requireReady(); seen();
    if (role && entry !== undefined) await agentSettings.save(role, entry, namesParts(context));
    if (perHour !== undefined) await agentSettings.setAgentMessagesPerHour(perHour);
    if (landedChange !== undefined) await agentSettings.setLandedCloseSettings(landedChange);
    if (outdatedChange !== undefined) await agentSettings.setOutdatedAskSettings(outdatedChange);
    if (dispositionChange !== undefined) { await agentSettings.setTurnDispositionSettings(dispositionChange); dispositionsDry = (await agentSettings.turnDispositionSettings()).dryRun; void store.snapshot().then(writeScopes).catch(() => undefined); }
    if (wakeChange !== undefined) await agentSettings.setParkedWakeSettings(wakeChange);
    if (updateChange !== undefined) { await agentSettings.setTaskUpdateSettings(updateChange); updatesDry = (await agentSettings.taskUpdateSettings()).dryRun; void store.snapshot().then(writeScopes).catch(() => undefined); }
    return agentSettingsView(true);
  });
  // The developer's timezone, reported by their Follow-up client: an agent's "tonight"/"tomorrow" snooze resolves in it,
  // not on this host's clock (often UTC). Kept across restarts; the last client to report wins.
  // A part of the workspace view a client's boundary left out (invariant 266): appended to client-drops.jsonl, capped.
  // Replies at once; the version read waits on the daemon, so the write runs after.
  handle(rpc.clientDropRpc, async drop => {
    void selfInstall().then(m => m.version, () => null).then(version => recordDrop(join(directory, "client-drops.jsonl"), drop, version)).catch(() => undefined);
    return { ok: true };
  });
  handle(rpc.clientTimeZoneRpc, async ({ timeZone }) => ({ ok: deviceZone.set(timeZone) }));
  // "Show Progress runs": off drops every Progress item at the next tick (the reader returns nothing), on reads again.
  // The big features' switches (invariant 242): one read and one write for Settings, the usage page and set_feature.
  handle(rpc.featuresRpc, async () => ({ features: await features.states() }));
  handle(rpc.setFeatureRpc, async ({ id, on }, { paseo }) => { await requireReady(); seen(); return { features: await features.set(id, on) }; });
  features.onSet((id, on) => {
    // Progress runs: the engine's reader holds its own copy of the switch.
    if (id === "progress") { outsideRuns.enabled = on; void engine.nudge(); }
    if (id === "compass") void sourceSetup?.switchSet(onboarding).catch(() => undefined);
    if (id === "slack") void slackSync();
    if (id === "task-links") { taskLinksOn = on; void store.snapshot().then(writeScopes).catch(() => undefined); }
    if (id === "coordination" && !on) { howTo.clear(); void store.snapshot().then(writeScopes).catch(() => undefined); }
    if (id === "task-nudges") { taskNudgesOn = on; void store.snapshot().then(writeScopes).catch(() => undefined); }
    if (id === "task-updates") { updatesOn = on; void store.snapshot().then(writeScopes).catch(() => undefined); }
    if (id === "turn-dispositions") { dispositionsOn = on; void store.snapshot().then(writeScopes).catch(() => undefined); }
    void writeBriefState().catch(() => undefined);
    feeds.home();
  });
  handle(rpc.setOutsideRunsRpc, async ({ progress }, { paseo }) => { await requireReady(); seen(); await agentSettings.setOutsideRuns(progress); outsideRuns.enabled = progress; void engine.nudge(); return agentSettingsView(true); });
  // Turn on Paseo's tools (tools-turn-on-waits-for-a-person): the person's button, through Paseo's own config API. An
  // agent reaches it only by the developer's Approve (OUTSIDE_CODE); the RPC bridge refuses its direct call.
  const turnOnRuns = new TurnOnRuns();
  handle(rpc.turnOnToolsRpc, async (input, { paseo }) => {
    await requireReady(); seen();
    return turnOnRuns.ask(input, async () => turnOnTools(input, { config: () => paseoConfig(), patch: await paseo.config.patches() ? p => paseo.config.patch(p) : null, label: providerLabel }));
  });
  handle(rpc.setWaitRpc, async ({ enable_wait }, { paseo }) => { await requireReady(); seen(); await agentSettings.setWait(enable_wait); return agentSettingsView(true); });
  handle(rpc.overseerActRpc, async ({ agentId, tool, args }, { paseo }) => {
    await requireReady(); seen();
    if (!(OVERSEER_TOOLS as readonly string[]).includes(tool)) throw new Error(`Unknown Assistant tool ${tool}.`);
    return overseer!.act(paseo, agentId, tool as OverseerTool, args);
  });
  // New (server/dispatch.ts, docs/dispatch.md): start work from a Linear issue, a GitHub issue or PR, a link or the
  // developer's words. Linear is read through mcpproxy only when New asks (new-reads-nothing-while-closed).
  const linearIssues = new LinearIssues(undefined, Date.now);
  const baseCache = new Map<string, { at: number; value: Promise<string | null> }>();
  const dispatchProjects = async (): Promise<DispatchProject[]> => {
    const rows = await gateway.directory.projects(60_000);
    // a-source-names-its-own-repo-and-holder: the repository is the project's remote key, else its checkout's origin.
    return Promise.all(rows.map(async p => ({ id: p.projectId, name: p.projectCustomName || p.projectDisplayName, repo: await gitProjectRepo({ kind: p.projectKind, key: p.projectKey, path: p.projectRootPath }), worktree: p.projectKind === "git", path: p.projectRootPath })));
  };
  const linkedOf = async () => Object.entries((await linkedStore.read()).workspaces);
  // a-taken-issue-is-not-a-suggestion: the one "which live workspace has this issue" map (shared/issue-workspace.ts):
  // a link or a tracked PR whose branch or title names the key. Built per read from state already in hand.
  const issueHolders = async () => {
    const [state, linked] = await Promise.all([store.snapshot(), linkedOf()]);
    const latest = (w: (typeof state.workspaces)[number]) => [w.mainWorkAt ?? "", ...w.batches.map(b => b.activityAt ?? b.sentAt ?? b.createdAt)].reduce((a, b) => b > a ? b : a, "");
    return issueWorkspaces({
      workspaces: state.workspaces.map(w => ({ id: w.id, title: w.title, archived: w.archived, enable_tracking: w.enable_tracking, activityAt: latest(w), prs: w.prs })),
      // Every linked item's key (a-source-names-its-own-repo-and-holder): a GitHub issue or a link is held like a Linear key.
      // Its link says which organization's, when someone gave one (`byLink`); one found by its key alone doesn't.
      links: linked.map(([id, l]) => [id, l.items.filter(i => i.key).map(i => ({ key: i.key, url: i.byLink ? i.url : null }))] as const),
    });
  };
  // New's view of it: each holder with the project it's in (Paseo's directory, cached), for resolveWhere.
  const takenIssues = async () => {
    const [holders, rows] = await Promise.all([issueHolders(), gateway.directory.read().catch(() => null)]);
    const projectOf = new Map((rows?.workspaces ?? []).map(w => [w.id, (w as { projectId?: string | null }).projectId ?? null]));
    return new Map([...holders].map(([key, h]) => [key, { ...h, projectId: projectOf.get(h.workspaceId) ?? null }]));
  };
  const dispatchStore = new DispatchStore(directory);
  const dispatcher = new DispatchService({
    featureGate: id => gate(id),
    store: dispatchStore,
    // Compass's suggestions for New's My issues and `{why}` (compass is set before New is ever opened).
    compass: async () => compass && await gate("compass:show") ? compass.suggestions() : [],
    images: imageStore,
    asksReplies: async key => {
      const page = await minePr(key) === true ? await prPage() : null, row = page?.prs.find(p => prKeyOf(p.repo, p.number).toLowerCase() === key.toLowerCase());
      return !!row && row.threads.total > row.threads.resolved && ["ask", "open"].includes(replyChoice(workflowFor(await prWorkflow.read(), row.repo, reviewRules().logins).workflow));
    },
    openThreads: async key => {
      if (await minePr(key) !== true) throw new Error(`${key} isn't known as the developer's own`);
      const { openThreads } = await import("./server/open-threads");
      return openThreads(key, (repo, query, variables) => withGithub({ path: "pr-details" }, () => githubApi().graphql(repo, query, variables)));
    },
    // An issue started from the queue is read on the server that listed it (its link says which); a typed key as before.
    linear: { list: o => linearIssues.list(o), search: q => linearIssues.search(q), get: async (key, url) => linearIssues.get(key, url ? await linearQueue?.serverOf(key, url) : null), reads: async (key, url) => !!await linearQueue?.serverOf(key, url) },
    github: async (kind, repo, number) => {
      const j = await withGithub({ path: "linked" }, () => githubApi().rest(repo, `repos/${repo}/${kind === "pr" ? "pulls" : "issues"}/${number}`)) as { title?: unknown; body?: unknown; state?: unknown; merged_at?: unknown } | null;
      if (!j || typeof j.title !== "string") return null;
      return { title: j.title, body: typeof j.body === "string" ? j.body : null, state: j.merged_at ? "merged" : typeof j.state === "string" ? j.state : null };
    },
    projects: dispatchProjects,
    // Team -> project -> workspaces that took an issue of that team (linked, or named by the record itself): where the
    // developer already starts that team's work (learnedTeams, D-P3-4).
    learned: async () => {
      const [rows, file, state] = await Promise.all([gateway.directory.read().catch(() => null), linkedStore.read(), store.snapshot()]);
      const projectOf = new Map((rows?.workspaces ?? []).map(w => [w.id, (w as { projectId?: string | null }).projectId ?? null]));
      return learnedTeams({
        linked: Object.entries(file.workspaces).map(([id, l]) => [id, l.items.filter(i => i.kind === "linear").map(i => i.key)] as const),
        records: state.workspaces.map(w => [w.id, workspaceRefs(w).map(r => r.raw)] as const),
        projectOf: id => projectOf.get(id), rejected: file.rejected, now: Date.now(),
      });
    },
    // Two organizations can have one team key: which do, from the linked items and the queue, and where each one's work is.
    teamOrgs: async started => {
      const [rows, linked, issues] = await Promise.all([gateway.directory.read().catch(() => null), linkedOf(), linearQueue?.snapshotIssues().catch(() => []) ?? []]);
      const projectOf = new Map((rows?.workspaces ?? []).map(w => [w.id, (w as { projectId?: string | null }).projectId ?? null]));
      return teamOrgs({ linked: linked.map(([id, l]) => [id, l.items.filter(i => i.kind === "linear")] as const), issues, started, projectOf: id => projectOf.get(id) });
    },
    existing: async source => {
      const state = await store.snapshot();
      const live = (id: string) => state.workspaces.find(w => w.id === id && !w.archived) ?? null;
      // The project it's in (Paseo's directory, cached): a source already being worked on goes there (resolveWhere).
      const projectOf = async (id: string) => (await gateway.directory.read().catch(() => null))?.workspaces.find(w => w.id === id)?.projectId ?? null;
      const owner = source.kind === "pr" && source.repo && source.number ? prOwner(state, source.repo, source.number) : null;
      const w = owner ? live(owner.workspaceId) : null;
      const tracked = w ? { workspaceId: w.id, title: w.title, state: "tracked" as const, via: "pr" as const, projectId: await projectOf(w.id) } : null;
      return sourceHolder(source, await takenIssues(), () => tracked);
    },
    taken: takenIssues,
    // The repository's default branch (origin/HEAD), read from the checkout once an hour.
    defaultBase: async projectId => {
      const hit = baseCache.get(projectId);
      if (hit && Date.now() - hit.at < 3_600_000) return hit.value;
      const value = (async () => {
        const project = (await dispatchProjects()).find(p => p.id === projectId);
        if (!project?.worktree) return null;
        const out = await new Promise<string>((resolve, reject) => execFile("git", ["-C", project.path, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { timeout: 5_000 }, (error, stdout) => error ? reject(error) : resolve(String(stdout))));
        return out.trim().replace(/^origin\//, "") || null;
      })().catch(() => null);
      baseCache.set(projectId, { at: Date.now(), value });
      return value;
    },
    catalog: () => providerCatalog.read(),
    // The action's own agent, else New's default: Settings -> Dispatch, which is the Overseer's agent until
    // someone picks one ("Same as the Overseer").
    agent: async (action, starting) => {
      // A start keeps the model and mode it goes out with, so it waits for Paseo instead of keeping a guess.
      const failed = (error: unknown) => { if (starting && paseoAway(error)) throw error; };
      const own = await agentSettings.role("dispatch").catch(() => null);
      const role = !own || own.same ? await agentSettings.role("overseer").catch(() => null) : own;
      const provider = action.agent?.provider ?? role?.provider?.split("/")[0] ?? "claude";
      const model = action.agent?.model ?? (action.agent?.provider ? null : role?.model ?? null);
      const mode = action.agent?.mode ?? (action.agent?.provider ? null : role?.mode) ?? (provider === "claude" ? "bypassPermissions" : null);
      const thinking = action.agent?.thinking ?? (action.agent?.provider ? null : role?.thinking ?? null);
      const selection = model ? `${provider}/${model}` : await providerModel(api, provider, undefined, failed);
      if (starting && !picksOwnMode(provider)) { const { error } = await providerCatalog.read(); if (error) failed(new Error(error)); }
      return {
        config: { provider: selection, ...await helperLaunch(provider, mode), ...(thinking ? { thinkingOptionId: thinking } : {}) },
        label: model ? `${provider} ${model}` : provider.charAt(0).toUpperCase() + provider.slice(1),
        picked: { provider, ...(model ? { model } : {}), ...(mode ? { mode } : {}), ...(thinking ? { thinking } : {}) }, isDefault: !action.agent,
      };
    },
    multiplicity: () => hostMultiplicity(),
    paseo: async () => api,
    // The Overseer's own dispatch needs the developer's ask or approval, as start_workspace always did.
    gate: async (actor, key, asked, work, url) => {
      if (!overseer || !await overseer.isAssistant(actor)) return null;
      return overseer.newWorkspaceGate(api, key, asked, work, url);
    },
    claim: async (actor, start) => {
      if (!overseer || !await overseer.isAssistant(actor)) return null;
      return overseer.claimStart(api, start);
    },
    afterCreate: async (record, source) => {
      if (!record.workspaceId) return;
      // Its link, so the workspace holds that organization's issue and no other one's with the same key.
      const { ref, key } = linkRef(source);
      if (ref) await linked.link(record.workspaceId, ref, { origin: "manual", by: record.by, title: source.title || null, key }).catch(() => undefined);
      for (const key of record.also ?? []) await linked.link(record.workspaceId, key, { origin: "manual", by: record.by, title: null }).catch(() => undefined);
      // any-agent-starts-a-workspace: followed whatever the project's default (the developer asked for this one), with the
      // developer's words as its goal, not the first line of its instructions.
      if (record.start) await engine.activate(record.workspaceId).then(() => store.mutateWorkspace(record.workspaceId!, w => { w.goal = record.start!.goal; })).catch(error => console.warn(`[follow-up] following a started workspace: ${(error as Error).message}`));
      await handoffs?.created({ dispatchId: record.id, workspaceId: record.workspaceId, agentId: record.agentId }).catch(() => undefined);
    },
    undone: async r => { await handoffs?.undone(r.id, r.leftBehind ?? null); },
    stopAndCheck: r => stopAndCheck(r, {
      stop: id => withDaemon(client => (client as unknown as UndoClient).cancelAgent(id)),
      agents: id => withDaemon(client => agentsNow(client as unknown as UndoClient, id)),
      terminals: async id => (await withDaemon(client => (client as unknown as UndoClient).listTerminals(undefined, undefined, { workspaceId: id }))).terminals.length,
      cwds: id => gateway.workspaceCwds.get(id) ?? [],
    }),
    onChange: () => { feeds.home(); heldPlans.changed(); },
    log: line => console.warn(`[follow-up] ${line}`),
  });
  // a-press-runs-its-plan: the starts on the Assistant's cards.
  const heldPlans: HeldPlans = new HeldPlans({
    store, dispatch: dispatcher, requests: new AskedStarts({ directory }), handoffs: { started: h => handoffs?.started(h) ?? Promise.resolve() },
    elsewhere: async () => { await fleet.known(); return fleet.outbox(); },
    send: questionId => engine.sendAnswer(ASSISTANT_KEY, questionId),
    arrived: async d => arrival({ to: d.to, assistant: (await overseer!.state()).agentId, sentAt: Date.parse(d.at), inChat: d.to && d.messageId ? await gateway.arrivedMessage(d.to, d.messageId, d.at, d.messageId) : null,
      turnStart: turnStartedAt.get(d.to ?? "") ?? null, endedTurn: endedTurnStart.get(d.to ?? "") ?? null, inTurn: d.to && turnsSeen.known(d.to) ? turnsSeen.open(d.to) : null }),
    tell: text => { void overseer?.state().then(s => { if (s.agentId) enqueueMessage(s.agentId, text, randomUUID()); }).catch(() => undefined); },
    asked: (questions, again) => { void overseer?.state().then(s => s.agentId ? again ? relayAgain?.(s.agentId, ASSISTANT_KEY, questions) : decisionsOpened(s.agentId, ASSISTANT_KEY, questions) : undefined).catch(() => undefined); },
    log: line => console.warn(`[follow-up] ${line}`),
  });
  let cardActs: CardActs | null = null;
  // a-pr-step-needs-permission: the cards of a workspace's agents, each workspace's pressed one after another.
  let stepCards: CardWorkers | null = null;
  const tidyStepCards = async () => stepCards?.forget(new Set((await store.snapshot()).workspaces.flatMap(w => w.archived ? [] : [w.id])));
  // An option starts work or does something else, so one of the two has nothing to do.
  engine.pressed = async (workspaceId, id) => { await (workspaceId === ASSISTANT_KEY ? Promise.all([heldPlans.run(id), cardActs?.run(id)]) : stepCards?.of(workspaceId).run(id)); await engine.turnedDown?.(workspaceId); };
  // answers-wait-on-one-card: what agents would answer on review comments, until the developer presses (server/pr-answers.ts).
  const prAnswers = new PrAnswers({
    directory, store, mode: questionMode, log: said => console.warn(`[follow-up] ${said}`),
    read: async (key, thread) => (await prInbox()).threadRead(key, thread), tails: async (key, threads) => (await prInbox()).threadTails(key, threads),
    allowed: async key => { const repo = parsePrKey(key)?.repo; return !!repo && stepAllowed(workflowFor(await prWorkflow.read(), repo, reviewRules().logins).workflow, "reply") && await minePr(key) === true; },
    reply: async (key, thread, body) => (await prInbox()).threadAct(key, thread, "reply", body, DEVELOPER), resolve: async (key, thread) => (await prInbox()).threadAct(key, thread, "resolve", undefined, DEVELOPER),
    asked: (caller, workspaceId, question) => { if (caller) void decisionsOpened(caller, workspaceId, [question]).catch(() => undefined); feeds.home(); },
  });
  const answersFailed = (error: unknown) => console.warn(`[follow-up] prepared answers: ${error instanceof Error ? error.message : String(error)}`);
  engine.turnedDown = workspaceId => prAnswers.answered(workspaceId).catch(answersFailed);
  // The setting that lets agents answer was turned on: what waited goes out now, not on the next pass.
  const workflowChanged = prWorkflow.onChanged;
  prWorkflow.onChanged = () => { workflowChanged(); if (!stopped && !loadError) void ready.then(() => prAnswers.evaluate(), () => undefined); };
  overseer!.held = heldPlans;
  fleet.onEnd = (item, end) => heldPlans.landed(item, end);
  void ready.then(async () => {
    if (stopped || loadError) return;
    await heldPlans.open(() => dispatcher.start());
    const cut = (error: unknown) => console.warn(`[follow-up] pressed cards can't go on: ${error instanceof Error ? error.message : String(error)}`);
    await cardActs?.open().catch(cut);
    for (const w of (await store.snapshot()).workspaces) if (!w.archived && w.questions.some(isStepCard)) await stepCards?.of(w.id).open().catch(cut);
    await prAnswers.open().catch(answersFailed);
    // Pasted images no queue item or waiting dispatch references (a crash between saving and queueing) are removed.
    const removed = await imageStore.sweep(async () => {
      // The chat lines' files first, the queue after: a batch that moves meanwhile is in one or the other.
      const lines = [...await lineImageIds(inboundFile), ...await lineImageIds(slackInboundFile), ...await lineImageIds(owedFile)];
      return [...lines, ...queue.imageIds(), ...await dispatcher.imageIds()];
    }).catch(error => { console.warn(`[follow-up] pasted images weren't cleaned up: ${String((error as Error)?.message ?? error)}`); return 0; });
    if (removed) console.warn(`[follow-up] removed ${removed} pasted image${removed === 1 ? "" : "s"} nothing referenced`);
    // Cards: an agent's spec link (set_spec, retired) becomes its `spec` card once; cards of workspaces gone from state go
    // with them, and copied media nothing references is removed.
    const state = await store.snapshot();
    const moved = await cards.migrateSpecs(state.workspaces.filter(w => w.spec?.source === "agent" && w.spec.url).map(w => ({ workspaceId: w.id, url: w.spec!.url!, title: w.spec!.title ?? null, by: w.spec!.by ?? null, at: w.spec!.at })));
    if (moved) console.warn(`[follow-up] moved ${moved} agent spec link${moved === 1 ? "" : "s"} into spec cards`);
    await cards.forget(new Set([...state.workspaces.map(w => w.id), ASSISTANT_CARDS]));
    await cards.sweep();
    // The workspace's copy of its card list, for cards shown before it existed (or a migrated spec card).
    for (const w of state.workspaces) if (w.shownCards?.length || (await cards.list(w.id)).cards.length) await stampCards(w.id);
  }).catch(() => undefined);
  // Settings -> Connections (server/morning-brief.ts): the queue's settings, the brief's clock and this week's plan
  // link. The plan reader is the ranker's (built below); the skill registry is imported once.
  // One store for the brief's settings and its sources (morning-brief.json).
  const morningBriefStore = new MorningBriefStore(directory);
  // The chat search follows the brief's Chat switch: a chat source turned off isn't searched.
  const chatAllowed = async () => {
    const g = await briefSources!.gate("chat");
    if (!g.on) throw new Error("Chat is off in Settings → Connections.");
    return g.allowed;
  };
  morningBrief = new MorningBrief({
    store: morningBriefStore, chat: mcpproxyChat({ allowed: chatAllowed }), env: () => process.env.FOLLOW_UP_PLAN_URL, deviceZone: () => deviceZone.value,
    readPlan: (url, by) => ranker!.readPlan(url, by),
    // The plan's items matched to issues and workspaces (the one predicate New reads): "14 items, 3 without an issue".
    lastRead: async () => {
      const p = (await ranker!.state()).planning;
      if (!p) return null;
      const holders = await issueHolders();
      const m = matchPlan(p.value.items, key => holders.get(key)?.workspaceId ?? null);
      return { url: p.url, at: p.at, title: p.value.title, items: p.value.items.length, withoutIssue: m.withoutIssue };
    },
    readPlans: async () => { if (await gate("compass:read")) await compass?.read("manual", { plans: true }); },
    onChange: () => feeds.home(), log: line => console.warn(line),
  });
  // The Morning brief's Linear queue (server/linear-queue.ts, docs/morning-brief.md): the whole queue swept each workday
  // morning through the same Linear reader, diffed against the last complete sweep. Its clock is the setting's zone,
  // else the developer's device's, else the host's; never a fixed one.
  const briefClock = () => morningBrief!.clock();
  linearQueue = new LinearQueue({
    store: new LinearQueueStore(directory),
    linear: linearIssues,
    allowed: async () => (await briefSources?.gate("linear", { cachedOnly: true }))?.allowed,
    settings: () => morningBrief!.settings(),
    clock: briefClock,
    // "Has a workspace" in the queue: the one predicate New and dispatch read (a-taken-issue-is-not-a-suggestion).
    workspaces: issueHolders,
    tight: () => !governor.allowsBackground(),
    onChange: () => feeds.home(),
    log: line => console.warn(line),
  });
  // The brief's one Since block (design §8): the queue's changes and what Compass heard, against the same stored point.
  handle(rpc.linearQueueRpc, async ({ filter, since, limit, open }) => {
    await requireReady();
    // Compass off: the queue screen shows what was kept and never sweeps a stale snapshot on open.
    const view = open && await gate("compass:read") ? await linearQueue!.open() : await linearQueue!.view({ filter, since, limit });
    return { ...view, compass: compass && await gate("compass:show") ? await compass.since(view.since).catch(() => null) : null };
  });
  handle(rpc.sweepQueueRpc, async ({ wait }, context) => { await requireReady(); if (!await gate("compass:read")) throw new Error(featureOffMessage("compass")); return linearQueue!.sweepNow(actorOf(context).kind === "agent" ? "agent" : "manual", wait === false ? 0 : undefined); });
  handle(rpc.briefSettingsRpc, async () => { await requireReady(); return morningBrief!.view(); });
  handle(rpc.setBriefSettingsRpc, async input => { await requireReady(); return morningBrief!.setQueue(input); });
  handle(rpc.briefPlanRpc, async ({ link }) => { await requireReady(); return link ? { ...await morningBrief!.planView(), preview: await morningBrief!.preview(link) } : morningBrief!.planView(); });
  handle(rpc.setBriefPlanRpc, async input => {
    await requireReady();
    const { plan: view, newUrl } = await morningBrief!.changePlan(input);
    // A new link: read it now in the background, so Settings shows its title and the next ranking has it.
    if (newUrl) void ranker!.readPlan(newUrl, "developer").then(() => feeds.home(), () => undefined);
    return view;
  });
  // An alias of compass_find for one minor release (the plan's pickers moved into Compass's source editor).
  handle(rpc.briefChatSearchRpc, async ({ kind, query }) => { await requireReady(); if (!await gate("compass:read")) throw new Error(featureOffMessage("compass")); return compass!.find(kind, query); });
  handle(rpc.dispatchSourcesRpc, async ({ fresh, query }) => { await requireReady(); return dispatcher.sources({ fresh, query }); });
  handle(rpc.dispatchPreviewRpc, async (input, context) => { await requireReady(); seen(); return dispatcher.preview(input, actorOf(context)); });
  // What it refuses says that nothing started: the app carries it to the host that asked (server/fleet.ts).
  handle(rpc.dispatchRpc, async ({ handed, ...input }, context) => { try { await requireReady(); seen(); return await dispatcher.dispatch(handed ? handedInput(input, handed) : input, actorOf(context)); } catch (error) { throw notStarted(error); } });
  handle(rpc.dispatchRecordsRpc, async () => { await requireReady(); return { records: await dispatcher.records() }; });
  handle(rpc.dispatchUndoRpc, async ({ dispatchId, queued }, context) => { await requireReady(); seen(); return queued ? dispatcher.cancel(dispatchId) : dispatcher.undo(dispatchId); });
  handle(rpc.dispatchActionsRpc, async () => { await requireReady(); return dispatcher.actions(); });
  handle(rpc.setDispatchActionsRpc, async ({ change }, context) => { await requireReady(); return dispatcher.setActions(change as ActionChange, actorOf(context), namesParts(context)); });
  handle(rpc.dispatchSettingsRpc, async () => { await requireReady(); return dispatcher.settings(); });
  handle(rpc.setDispatchSettingsRpc, async input => { await requireReady(); return dispatcher.setSettings(input); });
  overseer!.dispatcher = {
    preview: (input, actor) => dispatcher.preview(input as never, actor),
    dispatch: (input, actor) => dispatcher.dispatch(input as never, actor),
    projects: dispatchProjects,
    record: id => dispatcher.record(id),
  };
  // Summary: small model jobs through the shared runner, cached per workspace in about.json.
  // Every model call lands in the usage record (usage.jsonl, invariant 203); background jobs stop at the hourly
  // ceiling and while the account they run on is near a limit (Smart Session's meters, server/account-room.ts).
  const aiJobs = new AiJobs({ concurrency: 1, logPath: join(directory, USAGE_FILE), generic: jobAgentRunner({ paseo: () => api, directory, launch: helperLaunch }),
    accountHold: async job => accountHold(await usage.withLogins(), await jobAccount(job.provider, job.model), Date.now()) });
  // The ranker behind Home's Priority sort (1.4.0-beta.0). Its provider, model and limits come from the ranker role
  // in Settings -> Agents. Inputs are read-only: Follow-up's state, mcpproxy, gh, the plan.
  const installKind = () => onboarding.init().then(f => f.install, () => null);
  // AI priority's unset value is the install's default (rankerEnabled), which the registry reads too.
  const rankerOn = () => gate("ranker:run");
  const rankerRole = async () => {
    const r = await agentSettings.role("ranker");
    return { provider: r.provider, model: r.model, thinking: r.thinking, dailyCap: r.dailyCap ?? RANKER_ROLE_DEFAULT.dailyCap, maxPromptChars: r.maxPromptChars ?? RANKER_ROLE_DEFAULT.maxPromptChars, cadenceMinutes: r.cadenceMinutes ?? RANKER_ROLE_DEFAULT.cadenceMinutes };
  };
  // Every outside source is gated by Settings -> Connections's switches (shared/brief-sources.ts).
  // Compass off closes every input at once (invariant 242): AI priority then ranks from Paseo alone.
  // Review requests (invariant 373): the Pull requests page's search, shared. The reader loads on the first ask, as
  // the page does (invariant 328), and with the feature off it reads GitHub alone, so there is one search, never two.
  const rankSources = liveRankSources(aiJobs, { reviews: async o => (await (await prInbox()).reviewRequests(o)).map(p => ({ repo: p.repo, number: p.number, title: p.title, url: p.url, author: p.author.login })), queue: linearQueue, gate: async id => await gate("compass:inputs") ? briefSources!.gate(id) : { on: false }, model: async () => { const r = await rankerRole(); return r.provider === "claude" ? r.model : null; } });
  ranker = new Ranker({ directory, jobs: aiJobs, priorities: priorityStore, role: rankerRole, enabled: rankerOn, tight: async () => !governor.allowsBackground(),
    workstreams: async () => {
      const [rows, linked] = await Promise.all([overseer!.workstreams(), linkedOf()]);
      const links = new Map(linked.map(([id, l]) => [id, l.items.filter(i => i.byLink).map(i => ({ key: i.key, url: i.url }))]));
      return rows.map(w => ({ ...w, links: links.get(w.workspaceId) ?? [] }));
    },
    planningUrl: () => morningBrief!.planUrl(), clock: briefClock,
    windows: async () => { const q = await morningBrief!.settings(); return { chatHours: q.chatHours, calendarDays: q.calendarDays }; },
    sources: { ...rankSources, asks: async () => await gate("compass:inputs") ? briefSources!.askedItems() : [], compass: async () => compass && await gate("compass:show") ? compass.forRanker() : [] } });
  // sources-need-no-proxy (server/source-hosts.ts): without mcpproxy, the servers the developer's own Claude Code
  // lists serve every outside read (Codex's and Pi's are listed, not read), through guarded jobs on this runner. Only servers turned on are read.
  const agentReader = new AgentReader({
    jobs: aiJobs, store: new SourceToolsStore(directory), run: liveRun,
    // Only the harnesses on in Paseo's provider settings: the last catalog read, else one read (cached ten minutes).
    harnesses: async () => enabledHarnesses(providerCatalog.peek() ?? await providerCatalog.read().catch(() => null)),
    role: async () => { const r = await agentSettings.role("about"); return { provider: r.provider, model: r.model }; },
    wanted: async () => new Set(Object.entries((await morningBriefStore.read()).sources.on).filter(([id, on]) => on && id.startsWith("mcp:")).map(([id]) => id.slice(4))),
  });
  sourceDirectory().useAgent(agentReader);
  // The MCP endpoint the developer set (server/http-mcp.ts): tried before mcpproxy and the agent reader, in this worker.
  sourceDirectory().useHttp(new HttpMcpHost(async () => (await morningBriefStore.read()).sources.endpoint ?? null));
  // MCP Proxy beside the usual host, once a tool was connected through it (connect-through-mcp-proxy).
  sourceDirectory().useLinked(new HttpMcpHost(async () => (await morningBriefStore.read()).sources.linked ?? null));
  // The brief's sources (server/brief-sources.ts): what the host has, the switches, each source's health, Retry.
  briefSources = new BriefSources({
    store: morningBriefStore, tools: sourceDirectory(), deviceZone: () => deviceZone.value, keys: new EndpointKeys(join(directory, "mcp-endpoint")),
    ranker: async () => { const s = await ranker!.state(); return { lastRunAt: s.lastRunAt, health: s.health, errors: s.errors }; },
    sweep: () => linearQueue!.lastSweep(), tested: async () => await sourceSetup?.testedLines() ?? {},
    githubAccounts: () => githubApi().accounts(),
    probe: async (id, server) => {
      if (!await gate("compass:read")) throw new Error(featureOffMessage("compass"));
      if (id === "linear") return linearQueue!.retry(server);
      if (id === "github") { await rankSources.github({ fresh: true }); return; }
      if (id === "chat") { await rankSources.slack(Date.now() - 3_600_000); return; }
      if (id === "mail") { const now = Date.now(); await rankSources.mail!(now - 86_400_000, now); return; }
      if (id === "doc") { const r = await gate("compass:read") ? await compass?.read("manual") : null; if (r && !r.ok) throw new Error(r.error ?? "The last read failed."); return; }
      const now = Date.now();
      await rankSources.calendar!({ start: new Date(now).toISOString(), end: new Date(now + 86_400_000).toISOString(), timeZone: (await briefClock()).timeZone });
    },
    // Ask (server/ask.ts): the Summary's role, a fast model; the reads go through the same directory (tool-read only).
    ask: (server, opts) => askSource({ tools: sourceDirectory(), jobs: aiJobs, role: () => agentSettings.role("about") }, server, { ...opts, now: Date.now() }),
    room: async () => { const r = await agentSettings.role("about"); return aiJobs.hold({ provider: r.provider, model: r.model }); },
    tight: () => !governor.allowsBackground(),
    // Today's Ask items reach today's rank: the ranker's next tick (this loop) runs once, inside its cadence or not.
    onAsked: () => ranker?.markDue(),
    onChange: () => feeds.home(), log: line => console.warn(line),
  });
  // Setup by conversation (server/source-setup.ts, docs/morning-brief.md#setup-by-conversation): the Overseer's setup
  // tools. They find and read what the developer's agents have; they add no server and sign none in.
  sourceSetup = new SourceSetup({
    store: new SourceSetupStore(directory), tools: sourceDirectory(), reader: () => agentReader,
    sources: { view: opts => briefSources!.view(opts), check: opts => briefSources!.check(opts), set: change => setInputs(change), settled: () => briefSources!.settled() },
    timeZone: () => deviceZone.value ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  // The connect card (server/connect-tools.ts): a row turns green once what the developer connected on claude.ai answers
  // a test read. During the Assistant's setup it is told, so it goes on by itself.
  connectTools = new ConnectTools({
    sources: { view: () => briefSources!.view(), check: opts => briefSources!.check(opts), set: change => setInputs(change) },
    mcpProxy: new McpProxy({
      call: callPlugin, worksWell, listed: listedPlugin, tabIn: async () => (await overseer!.state()).workspaceId ?? null,
      linked: { read: async () => { const { linked, endpoint } = (await morningBriefStore.read()).sources; return { linked, endpoint }; }, set: async e => { await morningBriefStore.mutate(f => { f.sources.linked = e; }); } },
    }),
    test: server => sourceSetup!.test(server), tested: () => sourceSetup!.testedLines(), claude: () => agentReader.claudeAi(),
    onConnected: (_service, server, line) => void (async () => {
      if (!await overseerOn() || !(await sourceSetup!.state()).active) return;
      await overseer!.ask(api, connectedNote(toolName(server), line));
    })().catch(error => console.warn(`[follow-up] connect card: ${String((error as Error)?.message ?? error)}`)),
    onChange: () => feeds.home(),
  });
  // Nothing runs unset: a new install's Sources switch starts off (once); turning a source on turns it on. An install
  // that began before that default keeps its switch.
  void sourceSetup.freshDefault(onboarding, async () => { await features.set("compass", false); }).catch(error => console.warn(`[follow-up] sources default: ${String((error as Error)?.message ?? error)}`));
  // Compass (server/compass.ts, docs/compass.md): its settings beside the brief's, its notes in compass.json. Extraction
  // runs on the Summaries role, only on a provider Follow-up can guard (Claude, Codex).
  compass = new Compass({
    settings: morningBriefStore, store: new CompassStore(directory), tools: sourceDirectory(), jobs: aiJobs,
    role: async () => { const r = await agentSettings.role("about"); return { provider: r.provider, model: r.model, thinking: r.thinking, label: providerName(r.provider) }; },
    clock: briefClock, sweepAt: async () => (await morningBrief!.settings()).sweepAt,
    index: async () => {
      // Summaries off (off-means-fully-off): a saved sentence stays on disk but reaches no job.
      const [rows, holders, aboutFile, linked] = await Promise.all([overseer!.workstreams(), issueHolders(), summariesOn().then(on => on ? aboutStore.read() : { entries: {} as Record<string, { gist?: string }> }), linkedOf()]);
      const titles = new Map(linked.map(([id, l]) => [id, l.items.flatMap(i => i.title ? [i.title] : [])]));
      return {
        workspaces: rows.map(w => ({ id: w.workspaceId, title: w.title, summary: aboutFile.entries[w.workspaceId]?.gist ?? null, branch: w.branch, linked: titles.get(w.workspaceId) ?? [], prs: [] })),
        issueWorkspace: (key, url) => issueHolderOf(holders, key, url)?.workspaceId ?? null,
      };
    },
    // Each reader honours its input's switch in Settings -> Connections (a chat, docs or calendar server turned off isn't read).
    allowed: async recipeId => {
      if (recipeId === "chat") return chatAllowed();
      const g = await briefSources!.gate(recipeId);
      if (!g.on) throw new Error(`${recipeId === "doc" ? "Your docs are" : "Your calendar is"} off in Settings → Connections.`);
      return g.allowed;
    },
    tight: () => !governor.allowsBackground(), appOpen: () => appOpen(),
    issues: async () => (await linearQueue?.needs())?.issues ?? new Map(),
    orgs: async () => await linearQueue?.knownOrgs() ?? new Set(),
    // A Linear tracker place reads the sweep's own snapshot; a GitHub one, Follow-up's in-process GitHub reads.
    queue: async () => (await linearQueue?.snapshotIssues()) ?? [],
    github: { rest: (repo, path) => githubApi().rest(repo, path) },
    // Tell the agent (compass-reaches-an-agent-only-by-a-click): one queued message to the workspace's main agent.
    tell: async (workspaceId, text, by) => {
      const w = (await store.snapshot()).workspaces.find(x => x.id === workspaceId && !x.archived);
      if (!w?.mainAgentId) return null;
      enqueueMessage(w.mainAgentId, text, `compass-${randomUUID()}`, by === "developer" ? "developer" : by);
      return { agentId: w.mainAgentId };
    },
    // Plans come from Compass on arrival: this week's plan, its title read at once.
    onPlan: found => morningBrief!.recordPlan(found),
    onChange: () => { ranker?.markDue(); feeds.home(); }, log: line => console.warn(line),
  });
  // The daily message (server/daily-message.ts, docs/morning-brief.md#the-daily-message): the Overseer's page for today,
  // built from what the worker already holds; the chat read and its one fast-model call only when chat is on. A job,
  // never an Overseer turn (the-day-never-wakes-the-overseer); the card reaches its chat only while it is loaded.
  const dayGround = async (now: number): Promise<MessageGround> => {
    const [state, list, paseoList, priorities, settings, context, queue, kept, clock] = await Promise.all([store.snapshot(), inbox.list(), paseoWorkspaces(), priorityStore.read(), inboxSettings(),
      contextRequests.list(), nobodyOnIt().catch(() => undefined), ranker?.calendarToday(now).catch(() => null) ?? Promise.resolve(null), briefClock()]);
    const tracked = state.workspaces.filter(w => w.enable_tracking);
    // The archive review stays on its card: nothing about it goes into the day's message (review-stays-on-its-card).
    const home = (await homeAlerts().catch(() => [])).filter(a => !isArchiveReview(a));
    const raised = raisedLeads(countedAlerts(home), queue?.needs ?? []);
    const model = buildHome({ rows: list.rows, tracked, paseo: paseoList, now, sort: (settings as { home_sort?: SortMode }).home_sort, priorities, questions: context, raised: raised.length });
    const since = lastWorkdayEnd(now);
    const merged = tracked.flatMap(w => w.prs.flatMap(p => p.snapshot?.state === "MERGED" && p.snapshot.mergedAt && Date.parse(p.snapshot.mergedAt) >= since
      ? [{ title: p.snapshot.title, number: p.number, repo: p.repo, url: p.snapshot.url, at: p.snapshot.mergedAt }] : []));
    const signed = list.rows.filter(r => r.signedOffAt && Date.parse(r.signedOffAt) >= since);
    const sources: string[] = []; const errors: string[] = [];
    // Since yesterday's Linear lines: the brief's own Since block (the queue's changes, what Compass heard).
    let linear: MessageGround["linear"] = [];
    if (linearQueue && await gate("compass:show")) {
      const view = await linearQueue.view({});
      if (view.status.sweptAt) {
        const heard = compass ? await compass.since(view.since).catch(() => null) : null;
        linear = sinceBlock({ since: view.since, changes: view.changes, counts: view.counts, compass: heard }, now, clock.timeZone, queue?.needs ?? []).lines;
        if (view.status.last?.ok && zoned(Date.parse(view.status.sweptAt), clock.timeZone).day === zoned(now, clock.timeZone).day) sources.push("Linear");
      }
    }
    // Review requests: Follow-up's in-process GitHub reads (no model), gated like the ranker's.
    const failed: Record<string, string> = {};
    const reviews = await rankSources.github().then(r => { sources.push("GitHub"); return r; }, e => { if (!(e instanceof SourceOffError)) { errors.push(sourceErrorLine("GitHub", e)); failed[GITHUB_SOURCE] = errors[errors.length - 1]; } return []; });
    if (kept) sources.push("Calendar");
    // Each source that is on and what its read did (invariant 472): Settings -> Connections' own rows, which keep each read.
    const reads = briefSources ? briefReads((await briefSources.view({ check: false }).catch(() => null))?.sources ?? [], failed) : undefined;
    return { linear, merged, reviews, cleared: { line: signed.length ? `${signed.length} cleared on their own` : null, titles: signed.map(r => r.title).filter(Boolean).slice(0, 3) as string[] },
      needs: model.groups.find(g => g.id === "needs")?.items ?? [], others: model.groups.filter(g => g.id === "running" || g.id === "waiting").flatMap(g => g.items), nobody: queue?.needs ?? [], meetings: kept?.events ?? null, sources, readAt: sources.length ? new Date(now).toISOString() : null, errors, reads };
  };
  dailyMessages = new DailyMessages({
    store: dailyMessageStore, clock: briefClock, sweepAt: async () => (await morningBrief!.settings()).sweepAt, ground: dayGround,
    chat: async since => {
      // Chat off or unset (nothing-runs-unset): no read, so no model call either.
      if (!await gate("compass:inputs")) return null;
      const tool = await sourceDirectory().tool("chat", "messages").catch(() => null);
      if (!tool) return null;
      try {
        const messages = await rankSources.slack(since);
        return { label: chatLabel(tool.slice(0, tool.indexOf(":"))), candidates: messages.slice(0, ASK_CANDIDATES_MAX).map((m, i) => ({ id: `c${i + 1}`, where: m.where, who: m.who, text: m.text, at: m.at, url: m.url ?? null })) };
      } catch (e) { if (e instanceof SourceOffError || e instanceof NoSourceError) return null; throw e; }
    },
    pick: async (prompt, system, trigger) => {
      const r = await agentSettings.role("about");
      const out = await aiJobs.run({ name: "day-asks", outside: true, provider: r.provider, model: r.model ?? undefined, thinking: null, prompt, system, schema: askReplySchema, maxPromptChars: 30_000, maxOutputChars: 8_000, timeoutMs: 90_000, trigger: trigger === "morning" ? "background" : trigger });
      if (!out.ok) throw new Error(out.error);
      return out.value;
    },
    // Regenerate reads the sources again: the sweep goes out beside the chat read (one reader turn).
    again: () => [(async () => { if (linearQueue && await gate("compass:read")) await linearQueue.sweep("manual"); })().catch(() => undefined)],
    tight: () => !governor.allowsBackground(),
    onNewDay: m => { void briefClock().then(c => dayTimeline.sink(m, c.timeZone)).catch(() => undefined); },
    onChange: () => feeds.home(), log: line => console.warn(line),
  });
  // one-assistant-on-one-host (invariant 478): the app's side of the fleet. Facts for its choice, the choice itself
  // (this host's own Assistant steps aside when another host's is chosen: archived, its daily messages kept), the
  // courier's rows both ways and the Assistant's sends queued for another host.
  handle(rpc.fleetFactsRpc, async () => {
    await requireReady(); await fleet.known();
    const s = await overseer!.state();
    const on = await overseerOn().catch(() => true);
    const sources = anySourceOn((await morningBriefStore.read().catch(() => null))?.sources.on ?? {});
    return { contract: ASSISTANT_FLEET_CONTRACT, assistant: s.agentId && on && oneHost() ? { agentId: s.agentId, workspaceId: s.workspaceId, startedAt: s.startedAt } : null,
      sourcesSetUp: sources, tracked: (await store.snapshot()).workspaces.filter(w => w.enable_tracking).length, fleet: fleet.record(), retired: fleet.retired(), startsOnce: true };
  });
  handle(rpc.setFleetRpc, async (input, { paseo }) => {
    await requireReady(); seen();
    await fleet.known(); await overseer!.kept(); // stepping aside needs both: not readable now, nothing changes and the app tells again
    const before = oneHost();
    const { runsHere } = await fleet.set(input);
    let retired = false;
    // Stepped aside: archive this host's Assistant (its overseer.json and daily messages stay, so it comes back, handed
    // its last steps, if this host is ever the Assistant's again).
    if (before && !runsHere) {
      retired = await overseer!.stepAside(paseo);
      if (retired) await fleet.noteRetired(input);
    }
    if (runsHere !== before) feeds.home();
    return { runsHere, retired };
  });
  // This host's own queued dispatches ride along (invariant 505): the Assistant's host hands its own over in fleetRows.
  handle(rpc.fleetRowsOutRpc, async () => { await requireReady(); return { rows: (await overseer!.ownWorkstreams()).slice(0, SCALE.workspaces), outbox: (await fleet.due()).filter(i => i.dispatch) }; });
  handle(rpc.fleetRowsRpc, async ({ hosts }) => {
    await requireReady();
    if (!oneHost()) return { outbox: [] };
    await fleet.setRows(hosts as never);
    return { outbox: await fleet.due() };
  });
  handle(rpc.fleetDeliverRpc, async ({ id, agentId, text, by }) => {
    await requireReady();
    if (!gateway.directory.cached(agentId)) throw new Error(`No agent ${agentId} on this host.`);
    await inbox.noteDelivery(agentId, id, by);
    enqueueMessage(agentId, text, id, by);
    return { queued: true };
  });
  handle(rpc.fleetOutboxAckRpc, async ({ delivered, failed, trying }) => { await requireReady(); await fleet.ack(delivered, failed ?? [], trying ?? []); return { ok: true }; });
  handle(rpc.assistantHostRpc, async () => {
    await requireReady(); await fleet.known();
    const r = fleet.record();
    const multiHost = fleet.multiHost();
    const hereLabel = r?.hosts.find(h => h.id === r.here)?.label ?? "this host";
    const iso = (n: number) => new Date(n).toISOString();
    return {
      multiHost, host: r && multiHost ? { id: r.assistantHost, label: r.assistantLabel } : null, here: oneHost(), hosts: multiHost ? r!.hosts : [],
      retired: fleet.retiredLine(hereLabel),
      rows: fleet.hostRows().map(h => ({ host: h.label, count: h.rows.length, at: iso(h.at) })),
      queued: fleet.outbox().map(i => ({ host: i.hostLabel, agentId: i.agentId, at: iso(i.at) })),
      expired: fleet.expired().map(i => ({ host: i.hostLabel, agentId: i.agentId, text: i.text.slice(0, 300), at: iso(i.at) })),
      line: multiHost && r ? assistantHereLine(r.assistantLabel) : null,
    };
  });
  // Settings -> Connections and `compass`: every priority input in one view (one-place-for-priority-inputs): the Compass
  // sources, the built-in and mcpproxy inputs, this week's plan, and the brief's clock.
  const setInputs = async (input: SourcesChange) => {
    if ((input.retry || input.check || input.preview) && !await gate("compass:read")) throw new Error(featureOffMessage("compass"));
    const view = await briefSources!.set(input);
    if (input.on) feeds.home(); // a Linear server's issues leave or come back at once
    // A source turned on: the invite never shows again, and Sources (enable_compass) comes on if nobody ever set it.
    if (input.on && anySourceOn(input.on)) { await sourceSetup?.noteOn(); if (await sourceSetup?.heldOff()) await features.set("compass", true); }
    return view;
  };
  const compassAll = async () => {
    const [view, brief, inputs] = await Promise.all([compass!.view(), morningBrief!.view(), briefSources!.view({ check: false })]);
    return { ...view, plan: brief.plan, brief: { queue: brief.queue, clock: brief.clock }, inputs };
  };
  handle(rpc.compassRpc, async ({ workspace }) => {
    await requireReady();
    if (!workspace) return compassAll();
    const view = await compass!.view({ workspace });
    // Why it matters (the panel) and compass {workspace}: where AI priority puts this workspace ("2nd of 14"), and
    // the Overseer to ask about a note (its agent while it runs; none when off).
    const { byWorkspace } = freshPriorities(await priorityStore.read(), Date.now());
    const ranked = [...byWorkspace.values()].sort((a, b) => b.score - a.score);
    const at = ranked.findIndex(p => p.workspaceId === workspace);
    const p = at >= 0 ? ranked[at] : null;
    const o = await overseerStatus().catch(() => null);
    return { ...view, priority: p ? { rank: at + 1, of: ranked.length, reason: p.reason, source: p.sources[0] ? { kind: p.sources[0].kind, label: p.sources[0].label } : null } : null, overseer: o?.enabled && o.agentId ? o.agentId : null };
  });
  handle(rpc.compassFindRpc, async ({ kind, query }) => { await requireReady(); if (!await gate("compass:read")) throw new Error(featureOffMessage("compass")); return compass!.find(kind, query); });
  handle(rpc.compassNoteRpc, async (input, context) => {
    await requireReady();
    const ids = new Set((await store.snapshot()).workspaces.filter(w => !w.archived).map(w => w.id));
    if (!await gate("compass:note")) throw new Error(featureOffMessage("compass"));
    return compass!.note(input, actorBy(actorOf(context)), { workspaceExists: id => ids.has(id) });
  });
  handle(rpc.whySuggestedRpc, async input => { await requireReady(); if (!await gate("compass:note")) throw new Error(featureOffMessage("compass")); return compass!.why(input); });
  handle(rpc.setCompassRpc, async (input, context) => {
    await requireReady();
    const { plan, inputs, queue, ...own } = input;
    if (Object.values(own).some(v => v !== undefined)) {
      const ids = new Set((await store.snapshot()).workspaces.map(w => w.id));
      await compass!.set(own, actorBy(actorOf(context)), { workspaceExists: id => ids.has(id) });
    }
    if (queue) await morningBrief!.setQueue(queue);
    if (inputs) await setInputs(inputs);
    if (plan) {
      const { newUrl } = await morningBrief!.changePlan(plan);
      if (newUrl) void ranker!.readPlan(newUrl, "developer").then(() => feeds.home(), () => undefined);
    }
    return compassAll();
  });
  handle(rpc.readCompassRpc, async (_input, context) => { await requireReady(); if (!await gate("compass:read")) throw new Error(featureOffMessage("compass")); const r = await compass!.readWithin(actorOf(context).kind === "agent" ? "agent" : "manual"); return { ...r, view: await compassAll() }; });
  // Compass off: Settings -> Connections opening asks the host nothing, and Retry, Check again and Preview are refused.
  handle(rpc.briefSourcesRpc, async ({ check }) => { await requireReady(); return briefSources!.view({ check: !!check && await gate("compass:read") }); });
  handle(rpc.endpointKeyRpc, async input => { await requireReady(); return briefSources!.setKey(input); });
  handle(rpc.setBriefSourcesRpc, async input => { await requireReady(); return setInputs(input); });
  // Setup by conversation: the Overseer's setup tools (sources_scan, source_test).
  // A scan lists only; a test is one read the developer's setup asked for.
  handle(rpc.sourcesScanRpc, async () => { await requireReady(); return sourceSetup!.scan(); });
  handle(rpc.sourceTestRpc, async ({ server }) => { await requireReady(); return sourceSetup!.test(server); });
  // The connect card, in the Assistant's chat and in Settings → Connections: its rows, and one press on a row. Sources
  // turned off by the developer: no card and no look. Off only by a fresh install's default: the card turns it on.
  const sourcesUsable = async () => await gate("compass:read") || await sourceSetup!.heldOff();
  handle(rpc.connectToolsRpc, async ({ look }) => { await requireReady(); return await sourcesUsable() ? connectTools!.view({ look: !!look }) : { way: null, looking: false, rows: [] }; });
  handle(rpc.connectToolRpc, async input => {
    await requireReady();
    if ("install" in input) return connectTools!.install();
    if ("through" in input) return connectTools!.choose(input.through);
    if ("address" in input) return connectTools!.finish(input.service, input.address);
    return input.cancel ? connectTools!.cancel(input.service) : connectTools!.start(input.service);
  });
  // Set up (the invite, Settings -> Connections, New's Linear line, the message's footer): this click is the consent to
  // start the Overseer; it is asked to set up the developer's sources and the panel opens in setup.
  handle(rpc.sourceSetupStartRpc, async ({ ask }, { paseo }) => {
    await requireReady(); seen();
    if (!await overseerOn()) throw new Error(featureOffMessage("overseer"));
    await sourceSetup!.started();
    const s = await overseer!.ask(paseo, ask?.trim() || "Set up my sources.");
    feeds.home();
    return { agentId: s.agentId };
  });
  handle(rpc.sourceSetupStateRpc, async ({ finish }) => { await requireReady(); if (finish) { await sourceSetup!.finished(); feeds.home(); } return sourceSetup!.state(); });
  handle(rpc.rankStatusRpc, async () => { await requireReady(); return ranker!.status(); });
  // Returns at once: the run can take minutes on a slow model; Home polls rank-status and shows "Ranking...".
  handle(rpc.rankNowRpc, async ({ force }) => { await requireReady(); return { ...ranker!.start({ trigger: "manual", force: !!force }), running: true }; });
  const aboutContext = (): AboutContext => {
    return {
      prepare: ids => confirmTogether(ids, { directory: gateway.directory, hasTranscript: async id => hasTranscript(await agentRecords.known(id, { background: true }).catch(() => null)) }),
      async history(agentId, limit) {
        return summaryHistory(agentId, { directory: gateway.directory, connect: withDaemon, timeline: async () => {
          const page = await api.agents.ref(agentId).timeline.refetch({ direction: "tail", limit, projection: "canonical" });
          return [...page.entries].sort((a, b) => a.seqStart - b.seqStart).map(e => e.item);
        }, disk: async () => { const disk = await readTranscript(await agentRecords.known(agentId), limit); return disk ? { first: disk.first.map(i => i.text ?? ""), items: disk.tail } : null; } });
      },
      async subagents(agentId) {
        return [...(await agentsMeta(gateway.directory)).values()].filter(r => r.parent === agentId && r.title).map(r => r.title!);
      },
    };
  };
  const aboutStore = new AboutStore(directory);
  const about = new AboutService({
    role: () => agentSettings.role("about"),
    store: aboutStore, jobs: aiJobs, sources: liveSources(),
    workspace: async id => (await store.snapshot()).workspaces.find(w => w.id === id && w.enable_tracking && !w.archived) ?? null,
    context: aboutContext,
    firstMessage: async agentId => { await historyCache.load(); return historyCache.get(agentId)?.history.goal ?? null; }, roomForBackground: async () => governor.allowsBackground(), roomOnDemand: async () => governor.allowsExtras(),
    enabled: summariesOn,
  });
  handle(rpc.workspaceAboutRpc, async ({ workspaceId, open, refresh }, { paseo }) => { await requireReady(); seen(); return about.view(workspaceId, { open, refresh }); });
  // Rename title with AI (server/rename.ts): stored data only, Summaries' model, Paseo's own workspace title.
  const renamer = new RenameService({
    store: new RenameStore(directory), jobs: aiJobs, role: () => agentSettings.role("about"),
    titles: renameDaemon(withDaemon as never, () => gateway.directory.markDirty()),
    room: async () => governor.allowsExtras() ? null : "The VM is short on memory right now. Try again in a few minutes.",
    inputs: async (workspaceId, current) => {
      const w = (await store.snapshot()).workspaces.find(x => x.id === workspaceId) ?? null;
      const rows = await gateway.directory.read().catch(() => null);
      const row = rows?.workspaces.find(x => x.id === workspaceId) as { gitRuntime?: { currentBranch?: string | null } | null } | undefined;
      if (!w && !row) return null;
      const summary = await summariesOn() ? currentSummary((await aboutStore.read()).entries[workspaceId])?.gist ?? null : null;
      const links = (await linkedStore.read()).workspaces[workspaceId]?.items ?? [];
      // Agent titles from the cached list (no fetch_agent, no timeline): never wakes an agent.
      const agents = (rows?.agents ?? []).map(r => r.agent).filter(a => a.workspaceId === workspaceId && !a.archivedAt && a.title).map(a => a.title!);
      return { current, branch: row?.gitRuntime?.currentBranch ?? null, goal: w?.goal || null, summary, spec: w?.spec?.title ?? null,
        prs: (w?.prs ?? []).map(p => p.snapshot?.title ?? "").filter(Boolean), linked: links.map(l => ({ key: l.key, title: l.title })), agents: [...new Set(agents)] };
    },
  });
  handle(rpc.renameStatusRpc, async ({ workspaceId, suggest }) => { await requireReady(); return renamer.status(workspaceId, !!suggest); });
  handle(rpc.renameWorkspaceRpc, async ({ workspaceId, title, undo }, context) => {
    await requireReady();
    const out = await renamer.rename(workspaceId, { title, undo }, actorBy(actorOf(context)));
    // Home and the panel show the new name now, not after the next discovery pass.
    await store.mutate(state => { const w = state.workspaces.find(x => x.id === workspaceId); if (w) w.title = out.title; }).catch(() => undefined);
    return out;
  });
  // A hold of background AI work that lasts a day is said (server/day-hold.ts), on the loop below: no timer of its own.
  const dayHolds = new DayHolds({
    store: new DayHoldStore(directory), hold: job => aiJobs.hold(job), timeZone: async () => (await briefClock()).timeZone, tell: (text, key) => tellAssistant(text, key, async () => null), onChange: () => feeds.home(),
    used: async () => {
      const [summaries, sources, ranker] = await Promise.all([summariesOn(), gate("compass:read"), rankerOn()]);
      // Sources on isn't work for AI yet: a source has to be on that Compass takes notes from, or that is asked.
      const [reads, asks] = sources ? await Promise.all([compass?.extracts(), briefSources?.asks()]) : [];
      return agentsUsed({ summaries, compass: !!reads, asks: !!asks, ranker, oneHost: oneHost() }, role => agentSettings.role(role));
    },
  });
  // Pre-write overviews for what's in Needs you, so opening one there is instant. Every 10 minutes, capped per day.
  let aboutTimer: ReturnType<typeof setTimeout> | null = null;
  const aboutLoop = async () => {
    await ready;
    if (stopped || loadError) return;
    await dayHolds.check().catch(error => console.warn(`[follow-up] background AI hold: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    try {
      // Summaries off: no pass at all, not even the list it would start from.
      if (!await summariesOn()) throw new Error("off");
      const rows = (await inbox.list()).rows.filter(r => r.needs && !r.snooze);
      const state = await store.snapshot();
      // Needs you only, and never dormant workspaces.
      const ids = [...new Set(rows.map(r => state.workspaces.find(w => w.enable_tracking && !w.archived && !w.dormant && w.mainAgentId === r.agentId)?.id).filter((x): x is string => !!x))];
      await jobRuns().track("summaries", () => about.background(ids), () => Date.now() + 10 * 60_000);
    } catch { /* background only; the section writes on open */ }
    if (!stopped) aboutTimer = setTimeout(() => void aboutLoop(), 10 * 60_000);
  };
  aboutTimer = setTimeout(() => void aboutLoop(), 60_000);
  // Linked items (shared/linked.ts): carry over verified About links once, then note the workspace record's own
  // references and drain the Linear check queue on the same 10-minute cadence. An empty queue (the steady state)
  // costs one small file read and no MCP call.
  let linkedTimer: ReturnType<typeof setTimeout> | null = null;
  const linkedLoop = async () => {
    await ready;
    if (stopped || loadError) return;
    await linked.migrate(async () => (await aboutStore.read()).entries).catch(() => undefined);
    const state = await store.snapshot().catch(() => null);
    if (state) await linked.note(new Map(state.workspaces.filter(w => w.enable_tracking && !w.archived && !w.dormant).map(w => [w.id, workspaceRefs(w)]))).catch(() => undefined);
    await linked.drain().catch(() => undefined);
    if (!stopped) linkedTimer = setTimeout(() => void linkedLoop(), 10 * 60_000);
  };
  linkedTimer = setTimeout(() => void linkedLoop(), 90_000);
  // Local title recovery is independent of a panel/RPC response: one shared index, at most 4 MB for an unnamed backlog.
  let titleTimer: ReturnType<typeof setTimeout> | null = null;
  const titleLoop = async () => {
    await ready;
    if (stopped || loadError) return;
    if (governor.allowsBackground()) try {
      const state = await store.snapshot(), file = await linkedStore.read();
      await transcriptTitles.tick(state.workspaces, file.workspaces, async titles => {
        await linkedStore.mutate(file => { fillLinkedTitles(file, titles); });
        for (const w of (await store.snapshot()).workspaces) if (w.enable_tracking && workspaceNeedsTitles(w, titles)) await store.mutateWorkspace(w.id, current => { fillWorkspaceTitles(current, titles); });
      });
    } catch { /* a local miss never prevents following work */ }
    if (!stopped) titleTimer = setTimeout(() => void titleLoop(), 30_000);
  };
  titleTimer = setTimeout(() => void titleLoop(), 30_000);
  // Developer RPCs as agent tools (server/rpc-bridge.ts): the same handler the button's RPC runs; outside code is gated.
  const rpcBridge = makeRpcBridge(handlers as never, () => ({ paseo: api }));
  const agentApprovals = new AgentApprovals({ run: rpcBridge.callApproved, onChange: () => feeds.home() });
  // Home-level Needs-you rows: Follow-up's own approval requests first, then other plugins' asks. The one list Home,
  // the brief and daily_brief read (invariant 311).
  // The sources invite (shared/source-setup.ts inviteShown): a Follow-up row, on a host with data and no source ever on.
  const sourcesInvite = async () => {
    if (!sourceSetup || !briefSources) return [];
    const [snapshot, file, setupOn] = await Promise.all([store.snapshot(), morningBriefStore.read(), overseerOn()]);
    const row = await sourceSetup.invite({ hasData: snapshot.workspaces.some(w => !w.archived), anyOn: anySourceOn(file.sources.on), defaultsOn: sourceDirectory().host() !== "agent", setupOn });
    if (row) return [row];
    // Sources turned off by an update, on an install that has some: a hub's start on by themselves, an agent's are picked.
    const host = sourceDirectory().host();
    const off = await sourceSetup.offRow({ began: () => onboarding.beganBeforeSourcesDefault(), hasSources: anySourceOn(file.sources.on) || host === "mcpproxy" || host === "http",
      on: async () => (await displayBridge.read()).values.enable_compass !== false });
    return off ? [off] : [];
  };
  // one-row-for-old-tasks (shared/still-needed.ts): every quiet open task on this host in one row, built on each read
  // from the tasks and Settings -> Agents -> Ask about tasks nobody touched for. Landed work closes itself's tasks are left
  // to it while it writes (not its dry run).
  const stillNeededSaved = async (now = Date.now()) => { try { const s = await questionSettings.read(); return stillNeededValues(s.status === "ready" ? s.values as Record<string, unknown> : null, now); } catch { return stillNeededValues(null, now); } };
  const stillNeededSetting = async () => stillNeededDays((await stillNeededSaved()).still_needed_after);
  // "Never" reads no task at all (stillNeededList): no row, and tasks are left alone as before the setting.
  // While old asks move there (not their dry run), the closed agents' cards marked old join it; an agent that runs again has its card back in Needs you.
  const stillNeededTasks = async () => {
    const [asksLive, snapshot, landed, landedOn] = await Promise.all([agentSettings.outdatedAskSettings().then(s => !s.dryRun, () => false), store.snapshot(), agentSettings.landedCloseSettings().catch(() => null), gate("landed-closes:close").catch(() => false)]);
    const cards = async () => {
      const [{ rows }, { entries }] = await Promise.all([inbox.list(), inbox.store.snapshot()]), off = new Set(snapshot.workspaces.filter(w => w.archived).map(w => w.id));
      return rows.flatMap(r => { const b = r.brief?.quiet && r.status === "closed" && r.needs && !r.snooze ? entries[r.agentId]?.brief : null; return b && !off.has(r.workspaceId ?? "") ? [{ agentId: r.agentId, title: r.workspaceTitle ?? r.title, brief: b }] : []; });
    };
    return { workspaces: snapshot.workspaces, landedLive: !!landedOn && !!landed && !landed.dryRun, asksLive, cards: asksLive ? await cards() : [] };
  };
  const stillNeededNow = async (now = Date.now()) => { const v = await stillNeededSaved(now); return { hiddenUntil: v.still_needed_hidden_until, ...await stillNeededList(stillNeededDays(v.still_needed_after), now, stillNeededTasks) }; };
  const stillNeededLeft = async () => { const n = await stillNeededNow(); return n.tasks.length + n.asks.length; };
  // Asks a fact settled (server/outdated-asks.ts, an-ask-closes-only-on-a-fact): planned after each pass, at most every
  // 5 min; while its dry run is on (off by default) what it would do is only logged to outdated-asks.jsonl. No agent hears of it.
  const outdatedAsks = new OutdatedAsks(directory, {
    snapshot: () => store.snapshot(), settings: () => agentSettings.outdatedAskSettings(),
    quiet: async () => {
      // A setting that can't be read counts as hidden: nothing leaves Needs you for a row that may not be there.
      const saved = await questionSettings.read().catch(() => null), v = stillNeededValues(saved?.status === "ready" ? saved.values as Record<string, unknown> : null, Date.now());
      const days = stillNeededDays(v.still_needed_after), hidden = saved?.status !== "ready" || !!v.still_needed_hidden_until;
      if (days === null) return { days, tasks: new Set<string>(), hidden };
      const { workspaces, landedLive } = await stillNeededTasks();
      return { days, tasks: new Set(quietTasks(workspaces, { days, now: Date.now(), landedLive }).map(t => `${t.workspaceId}/${t.obligationId}`)), hidden };
    },
    cards: async () => {
      const [{ rows }, { entries }] = await Promise.all([inbox.list(), inbox.store.snapshot()]);
      const up = (status: string | undefined) => status === "idle" || status === "running" || status === "initializing";
      const status = new Map(rows.map(r => [r.agentId, r.status]));
      return {
        // An agent Paseo hasn't said is gone counts as loaded: an ask moves on what is known.
        loaded: id => status.has(id) ? up(status.get(id)) : gateway.directory.cached(id) ? up(gateway.directory.cached(id)!.status) : !gateway.directory.isGone(id),
        later: new Set(rows.flatMap(r => r.snooze ? [r.agentId] : [])),
        running: new Set(rows.flatMap(r => r.workspaceId && agentRunning(r) ? [r.workspaceId] : [])),
        cards: rows.flatMap(r => { const e = entries[r.agentId]; return e?.brief && e.needs && !e.goneAt ? [{ agentId: r.agentId, loaded: up(r.status), brief: e.brief }] : []; }),
      };
    },
    readPrs: askPrReader(() => githubApi()),
    close: async c => {
      if (!c.questionId) { await inbox.apply([{ agentId: c.agentId!, event: { type: "ask_ended", briefId: c.briefId!, why: c.reason } }]); return closedByFollowUp((await inbox.store.snapshot()).entries[c.agentId!]?.brief, c.briefId!); }
      let closed = false;
      await store.mutateWorkspace(c.workspaceId!, w => { const q = w.questions.find(x => x.id === c.questionId); if (q) closed = closeAsk(q, { at: c.at, reason: c.reason, by: null, auto: c.rule }); });
      return closed;
    },
    reopen: async c => {
      if (c.questionId) { await store.mutateWorkspace(c.workspaceId!, w => { undoDismiss(w, c.questionId!); }); return; }
      await inbox.apply([{ agentId: c.agentId!, event: { type: "ask_back", briefId: c.briefId! } }]);
      const now = (await inbox.store.snapshot()).entries[c.agentId!]?.brief;
      if (now?.id !== c.briefId || now?.state !== "open") throw new Error("The agent has said something newer since, so its old ask can't come back.");
    },
    mark: async m => {
      if (m.briefId) { await inbox.apply([{ agentId: m.agentId!, event: { type: "ask_quiet", briefId: m.briefId, quiet: m.quiet } }]); return; }
      await store.mutateWorkspace(m.workspaceId!, w => { const q = w.questions.find(x => x.id === m.questionId); if (q) { if (m.quiet) q.quiet = m.quiet; else delete q.quiet; } });
    },
    changed: () => feeds.home(),
  });
  // the-assistant-acts-on-their-word: what the Assistant merges, posts, closes and archives (server/their-word-gate.ts).
  const wordAgent = async (id: string) => (await api.agents.ref(id).refresh().catch(() => null))?.agent ?? { id };
  const wordRead = new Map<string, { at: number; state: string | null }>();
  const theirWord = new TheirWord({
    directory, sources: senderSources, store, mode: questionMode,
    applies: async caller => assistantCaller(await wordAgent(caller), currentAssistant),
    read: (agentId, limit) => chatTail(options => api.agents.ref(agentId).timeline.refetch(options as never), limit),
    turn: id => turnsSeen.open(id) ? { id: startedTurns.get(id) ?? null, at: turnStartedAt.get(id) ?? null } : null,
    known: async () => {
      const [state, rows, page] = await Promise.all([store.snapshot(), gateway.directory.read(), rpcBridge.call("follow.pr-inbox", {}).catch(() => null) as Promise<PrInboxView | null>]);
      return {
        workspaces: [...rows.workspaces.map(w => ({ key: w.id, title: (w as { title?: string | null }).title || w.name || "" })), ...fleet.hostRows().flatMap(h => h.rows.map(r => ({ key: `${h.hostId}:${r.workspaceId}`, title: r.title })))],
        prs: [...new Set([...state.workspaces.flatMap(w => w.prs.map(p => p.key)), ...(page?.prs ?? []).map(p => prKeyOf(p.repo, p.number))])],
        // Not read, or not yet: another repository can have the same number.
        ...(!page || readFailedEmpty(page) || (page.at === null && page.reading) ? { partial: true } : {}),
      };
    },
    holder: async agentId => (await assistantHolder(await wordAgent(agentId), currentAssistant, store))!,
    over: async (kind, keys) => {
      if (kind === "workspace") {
        const rows = await gateway.directory.read(), live = (k: string) => { const row = followedRow(rows, k); return !!row && !row.archivingAt; };
        return new Map(rows.workspaces.length && !gateway.directory.unanswered() ? keys.filter(k => !live(k)).map(k => [k, "archived"] as const) : []);
      }
      // A followed pull request's state is known; another one, or an issue, is read twice an hour at most.
      const prs = new Map((await store.snapshot()).workspaces.flatMap(w => w.prs.map(p => [p.key.toLowerCase(), p.snapshot?.state ?? null] as const))), now = Date.now();
      for (const [k, r] of wordRead) if (now - r.at >= 30 * 60_000) wordRead.delete(k);
      const due = keys.filter(k => !prs.get(k.toLowerCase()) && !wordRead.has(k));
      const { found } = due.length ? await askPrReader(() => githubApi(), kind === "issue")(due) : { found: new Map<string, { state: string }>() };
      for (const k of due) wordRead.set(k, { at: now, state: found.get(k.toLowerCase())?.state ?? null });
      return new Map(keys.flatMap(k => { const state = prs.get(k.toLowerCase()) ?? wordRead.get(k)?.state; return state && state !== "OPEN" ? [[k, `${k} ${state === "MERGED" ? "merged" : "closed"}`] as const] : []; }));
    },
  });
  engine.outdatedAsks = { evaluate: () => { theirWord.evaluate(); prAnswers.evaluate(); return outdatedAsks.evaluate(); } };
  // Its x hides it for two weeks (the-still-needed-row-can-be-hidden); still_needed keeps listing the tasks meanwhile.
  const stillNeededRows = async () => { const now = Date.now(); const row = await stillNeededRow(await stillNeededSaved(now), now, stillNeededTasks); return row ? [row] : []; };
  // The invite goes last: a suggestion, after every row that needs the developer, and no count includes it (countedAlerts).
  const homeRows = async () => [...agentApprovals.rows(), ...await stillNeededRows().catch(() => []), ...await archiveReviewRows().catch(() => []), ...await alerts.homeRows(), ...await deployHealth.row().then(r => r ? [r] : [], () => []), ...await sourcesInvite().catch(() => [])];
  // everything-in-needs-you-takes-a-reply: who a Reply can reach, and each Home row stamped with whether somebody can answer it.
  const replyAssistant = async () => overseer && await overseerOn() ? (await overseer.state().catch(() => null))?.agentId ?? null : null;
  const replyAlive = (id: string) => { const a = gateway.directory.cached(id); return !!a && !a.archivedAt; };
  // Drawing a Home row's Reply asks nothing: an agent the list lacks counts as there until Paseo said otherwise (it is
  // asked once, for the next read), and the send looks it up before anything goes out.
  const replyDrawn = async (named: string[]) => {
    gateway.directory.lookup(named);
    return { assistant: await replyAssistant(), alive: (id: string) => { const a = gateway.directory.cached(id) ?? gateway.directory.withArchived([id], [])[0]; return a ? !(a as { archivedAt?: string | null }).archivedAt : !gateway.directory.isGone(id); } };
  };
  const homeAlerts = async (): Promise<Alert[]> => {
    const rows = await homeRows();
    if (!rows.length) return rows;
    const reach = await replyDrawn(rows.flatMap(a => a.agentId ? [a.agentId] : []));
    const byId = rows.some(a => a.tasks) ? new Map((await store.snapshot()).workspaces.map(w => [w.id, w])) : null;
    return Promise.all(rows.map(async a => {
      const at = await alerts.repliedAt(alertId(a), a.title);
      const tasks = a.tasks?.map(t => { const r = repliedAt(byId?.get(t.workspaceId)?.replies, `task:${t.obligationId}`, t.title); return r ? { ...t, repliedAt: r } : t; });
      return { ...a, canReply: homeReplies(a, reach), ...(at ? { repliedAt: at } : {}), ...(tasks ? { tasks } : {}) };
    }));
  };
  /** What a Reply is about and who can answer it, as it is now: the send and its image check read the same. */
  const replyWorld: Pick<ItemReplyDeps, "world" | "look"> = {
    world: async t => {
      const [snapshot, assistant] = await Promise.all([store.snapshot(), replyAssistant()]);
      const shown = "card" in t ? (await cards.list(t.workspaceId)).cards.find(x => x.id === t.card) : undefined;
      return { workspaces: questionHolders(snapshot), home: "alert" in t ? await homeRows() : [], issues: "issue" in t ? (await nobodyOnIt())?.needs ?? [] : [], items: w => liveNeedItems(w, Date.now()), assistant, alive: replyAlive, card: () => shown ? { title: shown.title, by: shown.by } : null };
    },
    look: id => withDaemon(async client => { const a = await gateway.directory.live(client, id); return !!a && !a.archivedAt; }),
  };
  handle(rpc.replyItemRpc, async ({ target, words, replyId, images }, context) => {
    await requireReady(); seen();
    const actor = actorOf(context);
    return withImages(images, async refs => {
      const { agentId, at } = await sendReply({
        ...replyWorld,
        taken: async id => { const i = await queue.taken(`reply:${id}`, stableMessageId(`reply:${id}`)); return i?.ref.replyTitle && i.ref.agentId ? { agentId: i.ref.agentId, title: i.ref.replyTitle, workspaceId: i.ref.replyWorkspace ?? null } : null; },
        send: async (to, text, key, by, kept) => {
          const item = messageItem(to.agentId, text, stableMessageId(`reply:${key}`), by, kept);
          return queue.enqueueOnce(`reply:${key}`, { ...item, ref: { ...item.ref, replyTitle: to.title, ...(to.workspaceId ? { replyWorkspace: to.workspaceId } : {}) } });
        },
        mutate: (id, work) => store.mutateWorkspace(id, work),
        markHome: (id, title, when) => alerts.markReplied(id, title, when),
      }, { target, words, replyId, images: refs }, actor);
      return { agentId, agentTitle: gateway.directory.cached(agentId)?.title?.trim() || null, at };
    });
  });
  handle(rpc.stillNeededRpc, async () => {
    await requireReady();
    const [now, { workspaces, cards }] = await Promise.all([stillNeededNow(), stillNeededTasks()]);
    const said = <A extends StillNeededAsk>(a: A) => ({ ...a, text: askSays(a, workspaces, cards) });
    return { ...now, asks: now.asks.map(said), tasks: now.tasks.map(({ ask, ...t }) => ask ? { ...t, ask: said(ask) } : t), ...await outdatedAsks.listed() };
  });
  handle(rpc.hideStillNeededRpc, async ({ hide, after }) => {
    await requireReady();
    // Another setting in the same document saved between the read and the write: once more on the newer copy.
    for (let again = true; ; again = false) {
      const now = Date.now(), doc = await questionsBridge.read(), was = stillNeededValues(doc.values, now), next = hideStillNeeded(was, hide, now, after);
      try { await questionsBridge.write(doc.revision, { ...doc.values, ...next }); } catch (error) { if (again) continue; throw error; }
      feeds.home();
      return { after: next.still_needed_after, hiddenUntil: next.still_needed_hidden_until, was: was.still_needed_after };
    }
  });
  // The row's Keep and Drop, and keep_or_drop_task: the only way a quiet task is dropped (tasks-are-never-dropped-silently).
  handle(rpc.answerStillNeededRpc, async ({ workspaceId, obligationId, ask, expectedRevision, answer, note }, context) => {
    await requireReady();
    if (answer === "undo") { const { title } = await outdatedAsks.undo(ask!); return { ok: true, answer, title, left: await stillNeededLeft(), text: `“${title}” is open again. Follow-up won't close it by itself.` }; }
    const by = actorBy(actorOf(context));
    const { days, tasks, asks } = await stillNeededNow();
    /** Keep: back in Needs you. Drop: dismissed as with its x, so its agent hears nothing. */
    const settle = async (a: StillNeededAsk) => {
      if (answer === "keep") return outdatedAsks.keep(a.id);
      if (a.questionId) await store.mutateWorkspace(a.workspaceId!, w => { dismissItem(w, `question:${a.questionId}`, actorOf(context), Date.now()); w.updatedAt = new Date().toISOString(); });
      else await inbox.dismiss(a.agentId!, false, actorOf(context));
    };
    if (ask) {
      const a = asks.find(x => x.id === ask); if (!a) throw new Error("That ask is already answered or gone from the still needed? row. Refresh Needs you.");
      await settle(a); feeds.home();
      return { ok: true, answer, title: a.title, left: await stillNeededLeft(), text: answer === "keep" ? `Kept “${a.title}”. It's back in Needs you.` : `Dropped “${a.title}”. Its agent wasn't told.` };
    }
    const about = tasks.find(t => t.workspaceId === workspaceId && t.obligationId === obligationId)?.ask;
    let title = "";
    const result = await store.mutate(state => {
      const w = findWorkspace(state, workspaceId!);
      if (!w.enable_tracking || w.archived) throw new Error("Follow-up isn't following this workspace. Turn it back on in Follow-up settings, under Workspace exceptions.");
      const task = answerStillNeeded(w, { obligationId: obligationId!, expectedRevision, answer, note, days, by });
      title = task.title;
      if (answer === "drop") syncTaskQuestions(w, Date.now());
      changed(w); return w;
    });
    // The task's own question closed with it; another ask about it goes the same way.
    if (about && (answer === "keep" || result.questions.some(q => q.id === about.questionId && questionOpen(q)))) await settle(about);
    if (answer === "drop") void engine.nudge(result.id);
    feeds.home();
    const left = await stillNeededLeft();
    return { ok: true, answer, title, left, text: answer === "keep" ? (days === null ? `Kept “${title}”.` : `Kept “${title}”. It asks again after ${days} more quiet days.`) : `Dropped “${title}”. It's waived with your note in Activity.` };
  });
  handle(rpc.approvalActRpc, async ({ id, decision }, context) => { await requireReady(); return agentApprovals.act(id, decision, actorOf(context)); });
  // Settings -> Display is host-scoped: read it here, write it through the host's settings RPC, as the screen does.
  const displayBridge = {
    async read() { const state = await displaySettings.read(); if (state.status !== "ready") throw new Error(`Display preferences can't be read: ${state.error}`); return { revision: state.revision, values: state.values as Record<string, unknown> }; },
    async write(revision: string, values: Record<string, unknown>) {
      const result = await withDaemon(client => invokeSelf(id => client.invokePluginRpc(id, `settings.${displayPreferences.id}.write`, { revision, values }))) as { status?: string; error?: string } | null;
      // "saved", or "conflict" (someone changed them since the read) / "invalid".
      if (result?.status !== "saved") throw new Error(result?.status === "conflict" ? "Display preferences changed since the dry run. Run set_display again." : result?.error ?? "Display preferences weren't saved. Try again.");
      return result;
    },
  };
  // Settings -> Agents -> While a question waits for you, the host document `questions` (invariant 437): agents read and set it
  // through question_settings and set_question_mode, written through the host's settings RPC as the screen writes it.
  const questionsBridge = {
    async read() { const state = await questionSettings.read(); if (state.status !== "ready") throw new Error(`The question setting can't be read: ${state.error}`); return { revision: state.revision, values: state.values as Record<string, unknown> }; },
    async write(revision: string, values: Record<string, unknown>) {
      const result = await withDaemon(client => invokeSelf(id => client.invokePluginRpc(id, `settings.${questionPreferences.id}.write`, { revision, values }))) as { status?: string; error?: string } | null;
      if (result?.status !== "saved") throw new Error(result?.status === "conflict" ? "The question setting changed since the dry run. Run set_question_mode again." : result?.error ?? "The question setting wasn't saved. Try again.");
      return result;
    },
  };
  // 2.9: the Follow-up sidebar row's switch moves from `showSidebar` to `enable_follow_up_sidebar_row`, once per host;
  // the value carries over and readers take either name meanwhile (followUpRowOn).
  // The same write keeps the switches an install had before their default changed for new ones (keepInstallDefaults).
  const displayCarried = ready.then(async () => {
    const install = (await onboarding.init()).install, ran = await versions.read();
    for (let attempt = 0; ; attempt++) {
      const doc = await displayBridge.read(), { values, from, kept } = keepInstallDefaults(followUpRowMigration(doc.values) ?? doc.values, install, ran);
      settingsSync.keptHere("display", kept);
      try { if (values !== doc.values) await displayBridge.write(doc.revision, values); } catch (e) { if (attempt >= 2) throw e; continue; }
      if (from) await versions.carried(from);
      return;
    }
  }).catch(e => console.warn(`[follow-up] display: couldn't carry the saved switches over yet (${e instanceof Error ? e.message : e}); the next start tries again`));
  // your-settings-are-the-same-on-every-host (invariant 481, server/settings-sync.ts): each store as flat fields with
  // stamps; the app reads them (follow.settings-sync, follow.settings-feed) and writes each field's newest value to
  // the copies that differ (follow.settings-sync-apply). Workers never reach each other.
  // Dispatch's own project read (one gitProjectRepo reader, a-source-names-its-own-repo-and-holder). A list that differs
  // brings back what the sync left out: the app gets the settings again.
  const projectRepos = new KnownProjects({ read: dispatchProjects, changed: () => { if (!stopped) void settingsFeed.changed(); } }).get;
  const settingsSync = new SettingsSync({
    directory,
    here: () => fleet.record()?.here ?? null,
    tracked: async () => (await store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived).length,
    adapters: [
      // Read before the carry above, a switch it keeps would count as changed here now, and win on every other host.
      documentAdapter("display", { ...displayBridge, read: async () => { await displayCarried; return displayBridge.read(); } }, displayPreferences.schema.parse({}) as Record<string, unknown>),
      documentAdapter("questions", questionsBridge, questionPreferences.schema.parse({}) as Record<string, unknown>),
      followAdapter(store as never, projectRepos, async () => { void engine.nudge(); await archiveReview.synced().catch(e => console.warn(`[follow-up] archive review: ${e instanceof Error ? e.message : String(e)}`)); }),
      agentsAdapter(agentSettings as never, async () => {
        // As setting them here does: the dry runs first, then every switch, whose listeners rewrite scopes.json.
        dispositionsDry = (await agentSettings.turnDispositionSettings()).dryRun; updatesDry = (await agentSettings.taskUpdateSettings()).dryRun;
        await features.reread("agents");
      }),
      mapStoreAdapter("prWorkflow", { read: () => prWorkflow.read() as never, mutate: fn => prWorkflow.mutate(fn as never), defaults: emptyPrWorkflowConfig() as never, maps: ["repos"] }),
      mapStoreAdapter("reviewers", { read: () => reviewerStore.read() as never, mutate: fn => reviewerStore.mutate(fn as never), defaults: { defaults: [] }, maps: ["repos"] }),
      dispatchAdapter(dispatchStore as never, projectRepos),
      updatesAdapter({ read: () => updatesStore.read() as never, write: next => updatesStore.write(next as never), set: change => updater.setSettings(change as never) }),
    ],
  });
  const settingsFeed = new ValueFeed({ read: () => settingsSync.view() });
  settingsSync.onChange = () => void settingsFeed.changed();
  let touchTimer: ReturnType<typeof setTimeout> | null = null;
  settingsTouched = () => { if (touchTimer || stopped) return; touchTimer = setTimeout(() => { touchTimer = null; void settingsSync.observe().catch(() => undefined); }, 500); };
  // A change no RPC made (an agent tool that writes a store directly, a file edited by hand) is stamped within a
  // minute, but only while two hosts or more share Follow-up (one host: nothing to keep the same, and no timer).
  const settingsBeat = setInterval(() => { if (fleet.multiHost() && !stopped) void settingsSync.observe().catch(() => undefined); }, 60_000);
  settingsBeat.unref?.();
  handle(rpc.settingsSyncRpc, async () => { await requireReady(); return settingsSync.view(); });
  handle(rpc.settingsSyncApplyRpc, async ({ fields, summary, doneChoice }, { paseo }) => {
    await requireReady(); seen();
    const written = await settingsSync.apply(fields);
    if (summary) settingsSync.setSummary(summary);
    if (doneChoice !== undefined) await settingsSync.clearChoice(doneChoice);
    if (written.length) { feeds.home(); void writeBriefState().catch(() => undefined); }
    return { written };
  });
  const settingsHostsView = async () => {
    const summary = await settingsSync.summary(), choice = await settingsSync.choice();
    const hosts = summary?.hosts ?? [];
    const multiHost = hosts.length > 1;
    const labelOf = (id: string) => hosts.find(h => h.id === id)?.label ?? id;
    const byKey = new Map<string, { setting: string; values: { host: string; value: string }[] }>();
    for (const d of summary?.differ ?? []) byKey.set(d.key, { setting: d.setting, values: d.values.map(v => ({ host: v.host, value: v.value })) });
    const differ = [...byKey.values()];
    return {
      multiHost, hosts: hosts.map(h => ({ label: h.label, here: h.here, online: h.online, synced: h.synced })), differ,
      pending: choice ? { host: labelOf(choice.hostId), at: new Date(choice.at).toISOString() } : null,
      asOf: summary ? new Date(summary.at).toISOString() : null,
      line: !multiHost ? "Follow-up runs on one host: its settings are this host's." : differ.length
        ? `Settings are the same on every host except ${differ.length} set differently before they were kept the same: use_host_settings picks the host whose settings every host takes.`
        : "Settings are the same on every host: a change on one reaches the others the next time the app sees them.",
    };
  };
  handle(rpc.settingsHostsRpc, async () => { await requireReady(); return settingsHostsView(); });
  handle(rpc.settingsUseHostRpc, async ({ host }, context) => {
    await requireReady();
    const summary = await settingsSync.summary();
    const want = host.trim().toLowerCase();
    const pick = summary?.hosts.find(h => h.id.toLowerCase() === want || h.label.toLowerCase() === want);
    if (!pick || (summary?.hosts.length ?? 0) < 2) throw new Error(`No host named "${host}" has Follow-up${summary ? `: ${summary.hosts.map(h => h.label).join(", ")}` : ""}.`);
    if (!pick.synced) throw new Error(`${pick.label} runs an older Follow-up that doesn't keep settings the same. Update it first.`);
    await settingsSync.choose(pick.id, actorOf(context).kind === "agent" ? `agent:${(actorOf(context) as { agentId?: string }).agentId ?? ""}` : "developer");
    return settingsHostsView();
  });
  // No observation at start-up: it reads every settings store (and Paseo's projects), and a cold start's peak is the
  // worker's tightest budget. The app's first read or write observes first (view, apply), an RPC that may change a
  // setting observes 500 ms later, and with two hosts the minute's beat does (settings-sync-stays-off-start-up).
  // Report an issue's workspaces (server/report-send.ts): one per report, archived once it's filed, cancelled or failed.
  // Whether reports go to a workspace on this host now (invariant 470): kept current on every store change, so a
  // report agent's prompt (built synchronously) says so.
  let reportLocal = false;
  void ready.then(async () => { reportLocal = !!reportTarget(await store.snapshot()); }).catch(() => undefined);
  const reportWorkspaces = new ReportWorkspaces({
    path: join(directory, "reports.json"),
    rows: () => gateway.directory.read().catch(() => null), multiplicity: hostMultiplicity,
    // The Assistant's provider, and its mode too where the developer picked one. On Claude Code and Codex a report asks
    // for none, so their own default (which asks) stands.
    provider: async () => {
      const role = await agentSettings.role("overseer").catch(() => null);
      const provider = role?.provider?.split("/")[0] ?? "claude";
      const picked = picksOwnMode(provider) ? null : role?.mode;
      return { provider: await providerModel(api, provider), ...await helperLaunch(provider, picked) };
    },
    track: workspaceId => engine.activate(workspaceId),
    paseo: async () => api,
    local: () => reportLocal,
  });
  void ready.then(() => reportWorkspaces.sweep()).catch(() => undefined);
  // A dismissed report question is Don't file it (invariant 263): checked on every store change, and once more when a
  // dismissal still inside Undo's window has passed it (one timer at most).
  let reportTimer: ReturnType<typeof setTimeout> | null = null;
  const reportQuestions = (workspaces: Parameters<ReportWorkspaces["questionsChanged"]>[0]) => void reportWorkspaces.questionsChanged(workspaces).catch(() => undefined);
  reportWorkspaces.later = ms => {
    if (reportTimer || stopped) return;
    reportTimer = setTimeout(() => { reportTimer = null; void store.snapshot().then(state => reportQuestions(state.workspaces)).catch(() => undefined); }, ms);
  };
  const changedBeforeReports = store.onChanged;
  store.onChanged = async state => { await changedBeforeReports(state); reportQuestions(state.workspaces); reportLocal = !!reportTarget(state); };
  // Report an issue (server/report-issue/, adapter server/report-issue-adapter.ts): reads only while a report is prepared.
  const reportKit = followUpReporter({
    // Reports to a workspace on this host (server/report-local.ts, invariants 470 and 471).
    local: { dir: directory, snapshot: () => store.snapshot(), mutateWorkspace: (id, fn) => store.mutateWorkspace(id, fn), nudge: workspaceId => void engine.nudge(workspaceId) },
    session: { of: caller => reportWorkspaces.sessionOf(caller), end: (caller, outcome) => reportWorkspaces.end(caller, outcome) },
    gate: { applies: caller => theirWord.applies(caller), run: async (caller, r, post) => await theirWord.run(caller, { verb: "report", targets: [{ kind: "report", key: r.id, name: r.title, url: r.url }], texts: [r.body], ...(r.images ? { unseen: `${r.images === 1 ? "A picture" : `${r.images} pictures`} would become public with it, and ${r.images === 1 ? "it isn't" : "they aren't"} shown here.` } : {}) }, post) as Record<string, unknown> },
    github: githubApi(), updates: () => updatesView(), call: (method, input) => rpcBridge.call(method, input ?? {}), snapshot: () => store.snapshot(),
    resources: () => governor.current(), serverInfo: () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.() as never), logs: logRing,
    toolTransport: () => toolTransport, startedAt,
    // A report about one workspace: its agents from the directory (metadata only, wakes nothing); archived ones count, never
    // rows. The titles it hides are of all of them, archived ones too. A failed read of either stops the report.
    agentTitles: agentRecords.titles,
    agents: workspaceId => reportAgents(gateway.directory, workspaceId),
  });
  // request_secrets (an action, server/secret-requests.ts): the main agent and contributors may ask, and a contributor's
  // row names it. Read access, so an ask never moves work or reopens anything.
  const askSecrets = async (agentId: string, input: Record<string, any>) => {
    await requireReady();
    const agent = (await api.agents.ref(agentId).refresh().catch(() => null))?.agent;
    if (!agent?.workspaceId) throw new Error(`Cannot locate the caller's workspace: expected agent in a recorded workspace, received agent ${agentId}.`);
    // The Assistant's own workspace is never tracked: its secrets go on its record, like its other asks.
    const w = await assistantHolder(agent, currentAssistant, store) ?? agentWorkspace(await store.snapshot(), agentId, "read", agent.workspaceId, "pr");
    const asker = { workspaceId: w.id, agentId, askedBy: w.mainAgentId === agentId ? "main" as const : "contributor" as const, agentTitle: agent.title?.trim() || null };
    return { workspaceId: w.id, ...await secretRequests.ask(asker, input as { why: string; secrets: { name: string; kind?: "text" | "pem" | "json"; label?: string }[] }) };
  };
  // start_workspace for any followed main agent. `dispatcher` and `overseer` are set below, before any agent can call.
  const startWorkspace = new StartWorkspace({
    caller: async agentId => {
      const agent = (await api.agents.ref(agentId).refresh().catch(() => null))?.agent as { title?: string | null; provider?: string; workspaceId?: string | null; currentModeId?: string | null; runtimeInfo?: { modeId?: string | null } | null } | null | undefined;
      if (!agent?.workspaceId) return null;
      const w = followedRow(await gateway.directory.read().catch(() => null), agent.workspaceId);
      return { title: w?.name || agent.title || null, projectId: w ? w.projectId ?? null : undefined, provider: String(agent.provider ?? "").split("/")[0]!, mode: agent.currentModeId ?? agent.runtimeInfo?.modeId ?? null };
    },
    turns: agentId => developerTurns(limit => chatTail(options => api.agents.ref(agentId).timeline.refetch(options as never), limit), agentId, senderSources, Date.now()),
    teams: async () => knownTeams(await linkedStore.read()),
    projects: () => dispatchProjects(),
    catalog: () => providerCatalog.read(),
    dispatch: { preview: (input, actor) => dispatcher.preview(input, actor), dispatch: (input, actor) => dispatcher.dispatch(input, actor), wait: (id, ms) => dispatcher.wait(id, ms), records: () => dispatcher.records() },
    fleet: { record: host => fleet.recordFor(host), queueDispatch: (host, input, text) => fleet.queueDispatch(host, input, text) },
    link: async workspaceId => workspaceLink(await serverIdFrom(paseoHome)(), workspaceId),
  });
  const agentActionDeps: AgentActionDeps = { startWorkspace, assistantElsewhere: async (caller, target, asked, input) => await overseer?.dispatchElsewhere(api, caller, target, asked, input) ?? null,
    theirWord: { applies: caller => theirWord.applies(caller), run: (caller, act, work) => theirWord.run(caller, act, work),
      workspace: async id => { const w = followedRow(await gateway.directory.read(), id) as { title?: string | null; name?: string | null } | undefined; return { title: w?.title || w?.name || id, url: workspaceLink(await serverIdFrom(paseoHome)(), id) }; },
      mergeLabels: async repo => {
        const read = await labelQueues.mergeLabels(repo), row = (await prWorkflowView()).repos.find(r => repoKey(r.repo) === repoKey(repo)), all = (...ls: (string | null | undefined)[]) => ls.filter((l): l is string => !!l);
        return read && { unsure: read.unsure && !row?.queueSetting, merge: all(...read.merge, row?.queue?.label, row?.queueSetting && "label" in row.queueSetting ? row.queueSetting.label : null, ...row?.queueLabels ?? []), fast: all(...read.fast, row?.queue?.fast, row?.queueSetting && "fast" in row.queueSetting ? row.queueSetting.fast : null, ...row?.queueOthers?.fast ?? []) };
      } },
    fleet: { record: host => fleet.recordFor(host), queueDispatch: (host, input, text) => fleet.queueDispatch(host, input, text) }, timeZone: () => deviceZone.value, autoSendsHeld: () => !governor.allowsBackground(), store, prActions: actions, engine, inbox, priorities: priorityStore, about, agentSettings, wait: { status: currentWait }, outsideRuns, toolsOff: toolsOffRows, prWorkflows: () => prWorkflowView(), rpc: rpcBridge, approvals: agentApprovals, display: displayBridge, questions: questionsBridge, filters: filtersNow, installKind: () => onboarding.init().then(f => f.install, () => null), report: { run: (caller, args) => reportKit.reporter.run(caller, args) }, secrets: { ask: askSecrets }, agentTitle: async id => (await api.agents.ref(id).refresh().catch(() => null))?.agent?.title ?? null,
    pins: {
      async read(workspaceId) {
        const w = await api.workspaces.ref(workspaceId).refresh().catch(() => null) as { name?: string; title?: string | null; pinnedAt?: string | null } | null | undefined;
        return w && "pinnedAt" in w ? { title: w.title || w.name || workspaceId, pinnedAt: w.pinnedAt ?? null } : null;
      },
      async set(workspaceId, pinned) {
        return api.workspaces.ref(workspaceId).setPinned(pinned);
      },
    },
    // The directory's agent list (metadata only): a claim never loads or refreshes the main agent.
    agentInfo: async agentId => { const row = gateway.directory.cached(agentId) ?? (await gateway.directory.read()).agents.find(r => r.agent.id === agentId)?.agent; return row ? { status: row.status, activeTurn: row.activeTurn, pendingPermissions: row.pendingPermissions, archivedAt: row.archivedAt } : null; } };
  // a-pr-step-needs-permission: the one gate of every agent's step on a pull request (server/pr-steps-gate.ts).
  const savedReviewers = (repo: string) => { const now = askedFor(repo, null); return now.source === "repo" || now.source === "default" ? now.reviewers : []; };
  const stepContext: StepContext = {
    call: (method, input) => rpcBridge.call(method, input), workspace: id => agentActionDeps.theirWord!.workspace(id), mergeLabels: repo => agentActionDeps.theirWord!.mergeLabels(repo), saved: savedReviewers,
    into: async key => (await prPage()).prs.find(p => prKeyOf(p.repo, p.number).toLowerCase() === key.toLowerCase())?.baseMerged?.into ?? null,
    back: async key => (await prInbox()).undoBase(key),
  };
  const prPage = () => rpcBridge.call("follow.pr-inbox", {}) as Promise<PrInboxView>;
  // The shell's steps pass the same gate (docs/prs.md#the-shell): the agents' hook asks over a socket before a command runs.
  const shellFacts = new ShellFacts({
    known: async () => {
      const page = await prPage().catch(() => null);
      return [...(await store.snapshot()).workspaces.flatMap(w => w.prs.flatMap(p => p.snapshot ? [{ key: p.key, open: p.snapshot.state === "OPEN", draft: p.snapshot.draft, headBranch: p.snapshot.headBranch }] : [])),
        ...(page?.prs ?? []).map(p => ({ key: prKeyOf(p.repo, p.number), open: p.state === "OPEN", draft: p.draft, headBranch: p.headRef }))];
    },
    rest: (repo, path) => withGithub({ path: "pr-actions", priority: "agent" }, () => githubApi().rest(repo, path)), origin: folder => checkoutRepo(folder),
  });
  /** Whether the developer opened it, from any of their accounts; null: not known. */
  const minePr = async (key: string): Promise<boolean | null> => {
    const at = (await store.snapshot()).workspaces.flatMap(w => w.prs).find(p => p.key.toLowerCase() === key.toLowerCase())?.snapshot, author = at?.reviewers?.author;
    if (at?.mine !== undefined) return at.mine;
    if (author) return reviewRules().logins.some(l => l.toLowerCase() === author.toLowerCase());
    const page = await prPage(), row = page.prs.find(p => prKeyOf(p.repo, p.number).toLowerCase() === key.toLowerCase());
    if (row) return mineOf(row, page.logins);
    // Opened a moment ago, so nothing here follows it yet.
    const by = await shellFacts.author(key);
    return by ? reviewRules().logins.some(l => l.toLowerCase() === by.toLowerCase()) : null;
  };
  const stepGate = new StepGate({
    assistant: caller => theirWord.applies(caller), store, mode: questionMode,
    holder: async caller => {
      if (await theirWord.applies(caller)) return await assistantHolder(await wordAgent(caller), currentAssistant, store) ?? null;
      const id = (await wordAgent(caller) as { workspaceId?: string | null }).workspaceId;
      return (await store.snapshot()).workspaces.find(w => w.id === id && w.enable_tracking && !w.archived) ?? null;
    },
    family: async caller => {
      const agents = allAgents(await gateway.directory.read()), state = await store.snapshot();
      const above = await agentsAbove(caller, id => agents.find(r => r.agent.id === id)?.agent, { loaded: id => isLoaded(gateway.directory.cached(id)), assistant: a => assistantCaller(a, currentAssistant) });
      return above.map(a => ({ agent: a.id, holder: state.workspaces.find(w => w.id === a.workspaceId && w.enable_tracking && !w.archived) ?? null }));
    },
    workflow: async repo => workflowFor(await prWorkflow.read(), repo, reviewRules().logins).workflow,
    mine: minePr,
    allows: async (caller, key) => startAllows(caller, key, await dispatcher.allowedFor(caller)),
    word: (caller, act, work, as) => theirWord.run(caller, act, work, as), answers: prAnswers,
    freeze: (workspaceId, args) => (workspaceId === ASSISTANT_KEY ? cardActs! : stepCards!.of(workspaceId)).freeze(randomUUID(), "pr_step", args),
    asked: (caller, workspaceId, question) => { void decisionsOpened(caller, workspaceId, [question]).catch(() => undefined); feeds.home(); },
  });
  /** What a change of how pull requests ship lets agents do that they can't now. */
  const workflowGains = async (change: SetPrWorkflowInput) => {
    const now = await prWorkflow.read(), next = structuredClone(now);
    saveWorkflow(next, change, reviewRules().logins, true);
    return gains(now, next, knownRepos(await store.snapshot()), reviewRules().logins);
  };
  agentActionDeps.prSteps = {
    run: (...a) => stepGate.run(...a), loosen: (...a) => stepGate.loosen(...a), held: (...a) => stepGate.held(...a), saved: stepContext.saved, into: stepContext.into, back: stepContext.back,
    more: async (tool, args) => {
      if (tool === "use_host_settings") return ["Agents may then do on pull requests what that host's settings allow."];
      return gainLines(await workflowGains(args as SetPrWorkflowInput));
    },
  };
  agentActionDeps.stoppedMerge = async (keys, reason) => {
    const why = `${BY_AGENT}${reason}`, is = (a: string) => keys.some(k => k.toLowerCase() === a.toLowerCase());
    for (const w of (await store.snapshot()).workspaces.filter(w => !w.archived && w.prs.some(p => is(p.key)))) await store.mutateWorkspace(w.id, w => noteStopped(w, keys, why, Date.now(), randomUUID()));
    const page = await prInbox(); for (const k of keys) page.noteStop(k, why);
  };
  const agentActions = new AgentActions(agentActionDeps);
  // a-press-runs-any-plan: a pressed card runs the same dry run as the Assistant's tool, as the developer's own click. Only
  // a message says who wrote it, so an answer it sends goes as the Assistant's.
  const cardActions = new AgentActions({ ...agentActionDeps, theirWord: undefined, prSteps: undefined, approvals: undefined, inbox: { list: () => inbox.list(), act: input => inbox.act(input), noteAction: async () => undefined },
    rpc: { validate: (method, input) => agentActionDeps.rpc!.validate(method, input), call: (method, input, actor) => agentActionDeps.rpc!.call(method, input, method === "follow.answer-question" ? actor : DEVELOPER) } });
  const cardWorld = async (): Promise<CardWorld> => ({ state: await store.snapshot(), rows: (await inbox.list()).rows, now: Date.now(), timeZone: deviceZone.value, workflows: await prWorkflow.read().then(config => ({ config, logins: reviewRules().logins }), () => null) });
  const stepDry = (args: StepArgs, held: Record<string, unknown> = {}) => args.tool === SHELL_STEP ? shellGuard.plan(args) : stepPlan(args, {
    always: change => rpcBridge.call("follow.set-pr-workflow", change),
    // What the card of a setting showed goes along, so the save is held to it.
    dry: (by, tool, given) => cardActions.dry(by, tool, given, LOOSENS.includes(tool) ? held : {}), context: stepContext,
    heads: async () => new Map((await store.snapshot()).workspaces.flatMap(w => w.prs.map(p => [p.key, p.snapshot?.head ?? null] as const))),
    setting: async (tool, given, reply) => {
      if (tool === "use_host_settings") return { label: `Use ${String(given.host)}'s settings on every host`, detail: (await agentActionDeps.prSteps!.more(tool, reply.change)).join(" "), items: [{ key: "settings", name: `using ${String(given.host)}'s settings on every host`, exact: JSON.stringify(given.host) }] };
      const world = await cardWorld(), said = ON_A_CARD.set_pr_workflow!.say(reply, given, world), { shown: _shown, ...to } = reply.change ?? {};
      if (typeof said === "string") return said;
      const words = workflowWords(to as SetPrWorkflowInput, world.workflows!), all = await workflowGains(to as SetPrWorkflowInput);
      // It lets them do no more by now: the card says the change itself.
      return !words || typeof words === "string" || !all.length ? said : gainsSaid(said, all, words);
    },
  });
  const stepPermissions = new StepPermissions(directory);
  void ready.then(() => stopped || loadError ? undefined : stepPermissions.start()).catch(() => undefined);
  const shellGuard = new PrShellGuard({
    always: change => rpcBridge.call("follow.set-pr-workflow", change),
    facts: shellFacts, gate: stepGate, context: stepContext, permissions: stepPermissions, log: line => console.warn(`[follow-up] ${line}`),
    workflow: async repo => workflowFor(await prWorkflow.read(), repo, reviewRules().logins).workflow, mine: key => minePr(key),
  });
  // An agent told to wait for a card hears it when that card is dismissed or closes: whichever way, the store changed.
  const waitedCards = new LostCards({ store, holders: questionHolders, log: line => console.warn(`[follow-up] ${line}`),
    send: ({ key, agent, workspaceId, text }) => queue.enqueueOnce(key, { id: key, kind: "message", key: workspaceId, ref: { agentId: agent }, messageId: stableMessageId(key), text, priority: "now", state: "queued" }) });
  const changedBeforeCards = store.onChanged;
  store.onChanged = async state => { await changedBeforeCards(state); void waitedCards.look(state); };
  void ready.then(() => stopped || loadError ? undefined : waitedCards.start(), () => undefined);
  const guardSocket = new PrGuardSocket(directory, { takes: takesSteps, check: (call, gone) => ready.then(() => agentWrite(() => shellGuard.check(call, gone))) });
  void ready.then(() => stopped || loadError ? undefined : guardSocket.start()).catch(error => console.warn(`[follow-up] the shell guard isn't running: ${error instanceof Error ? error.message : String(error)}`));
  stepCards = new CardWorkers(workspaceId => new CardActs({
    at: workspaceId, store, reachable: () => dispatcher.reachable(), dry: (tool, args, held) => tool === "pr_answers" ? prAnswers.plan(args as never) : stepDry(args as StepArgs, held), world: cardWorld,
    send: questionId => engine.sendAnswer(workspaceId, questionId), asked: () => feeds.home(), over: () => engine.turnedDown?.(workspaceId), log: line => console.warn(`[follow-up] ${line}`),
  }));
  cardActs = new CardActs({
    store, over: () => engine.turnedDown?.(ASSISTANT_KEY), reachable: () => dispatcher.reachable(),
    dry: async (tool, args, carries) => {
      if (tool === "pr_step") return stepDry(args as StepArgs, carries);
      if (tool === "pr_answers") return prAnswers.plan(args as never);
      const assistant = (await overseer!.state()).agentId;
      if (!assistant) throw new Error("The Assistant isn't there now.");
      const paseo = api;
      return tool === "send_to_agent" ? { reply: await overseer!.sendPlan(paseo, args as never), run: began => overseer!.sendPressed(paseo, args as never, began) } : cardActions.dry(assistant, tool, args, carries);
    },
    world: cardWorld,
    send: questionId => engine.sendAnswer(ASSISTANT_KEY, questionId),
    asked: questions => { void overseer?.state().then(s => s.agentId ? decisionsOpened(s.agentId, ASSISTANT_KEY, questions) : undefined).catch(() => undefined); },
    log: line => console.warn(`[follow-up] ${line}`),
  });
  overseer!.onSent = (agentId, text) => { void cardActs?.sent(agentId, text).catch(() => undefined); };
  // 0.15 polls priorities once a minute; the raised issues (Q8) ride the same answer instead of a read of their own.
  handle(rpc.prioritiesRpc, async () => { polledAt = Date.now(); return { items: await shownPriorities(), queue: await nobodyOnIt(), alerts: await homeAlerts(), compass: await compassLines() }; });
  // The chat's created cards: the engine's directory snapshot as it stands (never waits on or asks the daemon, wakes
  // nothing) and the store. Before the engine's first read the cards just show no state yet.
  // The engine's snapshot as it stands, plus remembered archived agents; ids it lacks are looked up once, not awaited.
  // From the directory's rows as they stand (an-ack-never-waits: never a daemon read in the reply); before the first
  // read it starts one and says so, and the client asks again.
  // Another plugin moving or copying a workspace between hosts (shared/workspace-transfer.ts): export, import, moved.
  handle(rpc.workspaceExportRpc, async ({ workspaceId, mode }, { paseo }) => {
    await requireReady();
    const workspace = await paseo.workspaces.ref(workspaceId).refresh().catch(() => undefined);
    if (!workspace) throw new Error("No workspace with that id on this host.");
    const w = (await store.snapshot()).workspaces.find(x => x.id === workspaceId);
    const bundle = exportBundle(w, (await linkedStore.read()).workspaces[workspaceId], mode, workspace.name || "Workspace");
    return { bundle, counts: bundleCounts(bundle) };
  });
  handle(rpc.workspaceImportRpc, async ({ workspaceId, bundle: raw, agentMap }, { paseo }) => {
    await requireReady();
    const bundle = parseBundle(raw);
    const workspace = await paseo.workspaces.ref(workspaceId).refresh().catch(() => undefined);
    if (!workspace) throw new Error("No workspace with that id on this host.");
    for (const id of Object.values(agentMap)) {
      const agent = (await paseo.agents.ref(id).refresh().catch(() => undefined))?.agent;
      if (agent?.workspaceId !== workspaceId) throw new Error("An agent in the agent map isn't in this workspace.");
    }
    const input = { workspaceId, title: workspace.name || bundle.workspace.title, bundle, agentMap, now: Date.now() };
    // Tasks and PRs first: a refusal there (no main agent to give them to, or a workspace that already has some) writes nothing.
    const result = await store.mutate(state => importWorkspace(state, input));
    let links = 0;
    await linkedStore.mutate(file => { links = importLinks(file, workspaceId, bundle); });
    if (result.tracked) void engine.nudge(workspaceId);
    return { ...result, links };
  });
  handle(rpc.workspaceMovedRpc, async ({ workspaceId, host }) => {
    await requireReady();
    let tasks = 0;
    if ((await store.snapshot()).workspaces.some(w => w.id === workspaceId)) await store.mutateWorkspace(workspaceId, w => { tasks = markMoved(w, host, Date.now()); });
    return { tasks };
  });
  handle(rpc.agentTitlesRpc, async () => {
    const rows = gateway.directory.snapshot();
    if (!rows) { void gateway.directory.read().catch(() => undefined); return { agents: [], ready: false }; }
    const live = rows.agents.filter(({ agent }) => !agent.archivedAt);
    return { agents: live.map(({ agent }) => [agent.id, agent.title ?? null, agent.workspaceId ?? null] as [string, string | null, string | null]), ready: true, active: newestActivity(live.map(({ agent }) => agent)) };
  });
  handle(rpc.createdItemsRpc, async input => { gateway.directory.lookup(input.agentIds); return createdItems(input, gateway.directory.snapshotFor(input.agentIds), (await store.snapshot()).workspaces); });
  // The Report sheet: where the report's workspace would open (directory metadata only; nothing is loaded), Send, the
  // outcomes it toasts, and Open on GitHub when there's no place.
  handle(rpc.reportPlaceRpc, async ({ workspaceId }, { paseo }) => {
    seen();
    const rows = await gateway.directory.read().catch(() => null);
    const live = (rows?.workspaces ?? []).filter(w => !w.archivingAt);
    const named = workspaceId ? live.find(w => w.id === workspaceId) ?? null : null;
    // Opened from nowhere in particular (Settings, CmdK, a toast): the most recently used workspace with a project.
    const recent = (rows?.agents ?? []).map(r => r.agent).filter(a => !a.archivedAt && a.workspaceId).sort((x, y) => (Date.parse(y.lastUserMessageAt ?? y.createdAt) || 0) - (Date.parse(x.lastUserMessageAt ?? x.createdAt) || 0));
    // A workspace with no project has no folder to start a report in: it starts where any other report would.
    const from = (named?.projectId ? named : null) ?? recent.map(a => live.find(w => w.id === a.workspaceId && w.projectId)).find(Boolean) ?? live.find(w => w.projectId) ?? null;
    return { fromWorkspaceId: from?.id ?? null, project: reportPlace(rows, from?.id, await hostMultiplicity()), subject: named ? { id: named.id, title: named.name } : null };
  });
  handle(rpc.reportSendRpc, async (input, { paseo }) => { seen(); return reportWorkspaces.start({ kind: input.kind, text: input.text, error: input.error, fromWorkspaceId: input.fromWorkspaceId ?? input.workspaceId ?? null, subjectId: input.workspaceId ?? null }); });
  handle(rpc.reportOutcomesRpc, async ({ seen: shown }) => {
    if (shown?.length) await reportWorkspaces.seen(shown);
    return { outcomes: (await reportWorkspaces.outcomes()).map(r => ({ id: r.id, kind: r.kind, title: r.title, state: r.state, url: r.url, issueTitle: r.issueTitle, reason: r.reason, where: r.where })), open: await reportWorkspaces.openCount() };
  });
  // Finished workspaces leave (shared/finish.ts, finished-is-one-function): Home's model decides what is ready to
  // archive, here as on the client, so finish_status, Archive N and archive_finished count the same rows.
  const finishModel = async () => {
    const [state, list, paseoList, context, me] = await Promise.all([store.snapshot(), inbox.list(), paseoWorkspaces(), contextRequests.list(), overseer ? overseer.state().catch(() => null) : null]);
    const tracked = state.workspaces.filter(w => w.enable_tracking && !w.archived);
    const model = buildHome({ rows: list.rows, tracked, paseo: paseoList, now: Date.now(), questions: context, hidden: me?.workspaceId ? [me.workspaceId] : [] });
    const titles = new Map(paseoList.map(w => [w.id, w.name]));
    // The workspace's one row (oneRowPerWorkspace), whichever key it carries (its own, or its main agent's).
    const byWorkspace = new Map<string, Workstream>();
    for (const s of model.byKey.values()) if (s.workspaceId && (!byWorkspace.has(s.workspaceId) || s.key === `ws:${s.workspaceId}`)) byWorkspace.set(s.workspaceId, s);
    const rows = tracked.flatMap(w => {
      const row = byWorkspace.get(w.id);
      if (!row) return [];
      const f = finished(w);
      return [{ workspaceId: w.id, title: titles.get(w.id) ?? w.title, finished: f.finished, done: !!w.completion, readyToArchive: row.readyToArchive, line: row.readyToArchive ? FINISHED_WORD : f.stay?.line ?? row.line, w }];
    });
    return { rows, titles };
  };
  handle(rpc.finishStatusRpc, async ({ workspaceId }) => {
    await requireReady();
    const { rows } = await finishModel();
    const toArchive = rows.filter(r => r.readyToArchive).length;
    return { toArchive, confirm: archiveAllConfirm(toArchive), workspaces: rows.filter(r => !workspaceId || r.workspaceId === workspaceId).map(({ w: _w, ...r }) => r) };
  });
  // Archive N and archive_finished (archive-never-forces, archive-never-wakes): only rows Home shows ready to archive,
  // each re-read right before Paseo's own archive request, never forced.
  handle(rpc.archiveFinishedRpc, async ({ workspaceIds }, context) => {
    await requireReady();
    const paseo = (context as { paseo?: PaseoApi } | undefined)?.paseo ?? api;
    if (!paseo?.workspaces || typeof paseo.workspaces.archive !== "function") throw new Error("This Paseo can't archive from a plugin; archive from Paseo's sidebar.");
    const { rows, titles } = await finishModel();
    const ready = rows.filter(r => r.readyToArchive && (!workspaceIds || workspaceIds.includes(r.workspaceId)));
    const outcomes = await archiveFinished(ready.map(r => r.w), titles, {
      readGit: w => finishGit.read(w),
      restoreMcp: id => restoreMcpConfig(gateway.workspaceCwds.get(id) ?? []),
      archive: id => paseo.workspaces.archive(id) as Promise<ArchiveResult>,
    });
    for (const id of workspaceIds ?? []) if (!ready.some(r => r.workspaceId === id)) outcomes.push({ workspaceId: id, title: titles.get(id) ?? id, outcome: "skipped", line: rows.find(r => r.workspaceId === id)?.line ?? "Not followed" });
    gateway.directory.markDirty();
    return { outcomes, line: archiveResultLine(outcomes) };
  });
  // The weekly archive review (server/archive-review.ts): off unless the developer chose a day and hour.
  // Its jobs run on Dispatch's provider and model, or the Assistant's when Dispatch has none of its own.
  const reviewerRole = async () => {
    const own = await agentSettings.role("dispatch").catch(() => null);
    const role = !own || own.same ? await agentSettings.role("overseer").catch(() => null) : own;
    return { provider: role?.provider?.split("/")[0] ?? "claude", model: role?.model || null, thinking: role?.thinking ?? null };
  };
  /** Folders a press proved while no pass had found them (server/proven-folder.ts): the review's alone. */
  const pressFolders = new Map<string, string[]>(), reviewFolders = (id: string) => foldersOf(id, gateway.workspaceCwds, pressFolders);
  const archiveReview: ArchiveReview = new ArchiveReview({
    directory,
    setting: async () => (await store.snapshot()).archive_review ?? null,
    timeZone: async () => (await briefClock()).timeZone,
    candidates: async () => (await finishModel()).rows.filter(r => r.finished).map(r => ({ w: r.w, title: r.title })),
    workspace: async id => (await store.snapshot()).workspaces.find(w => w.id === id) ?? null,
    agents: async (id, fresh) => {
      const { rows, absent } = fresh ? await gateway.directory.workspaceAgents(id) : { rows: await gateway.directory.read(), absent: null };
      return allAgents(rows).map(r => r.agent).filter(a => a.workspaceId === id && !absent?.has(a.id));
    },
    // Metadata only, never a load. Paseo also answers to the start of an id and to a title.
    agent: id => withDaemon(async client => { const a = (await client.fetchAgent(id))?.agent; return a?.id === id ? a : null; }),
    cwds: reviewFolders,
    knowsFolder: id => knowsFolder(id, gateway.workspaceCwds, pressFolders, async () => { const { rows, absent } = await gateway.directory.workspaceAgents(id); return { ...rows, agents: allAgents(rows).filter(r => !absent.has(r.agent.id)) }; }),
    folderStays: async id => keepsFolder(followedRow(await gateway.directory.read(), id)),
    readGit: w => finishGit.read(w, reviewFolders(w.id)),
    restoreMcp: id => restoreMcpConfig(reviewFolders(id)),
    refreshPrs: w => engine.readPrsNow(w),
    locate: chatFile(agentRecords.known),
    archive: async id => {
      const out = await api.workspaces.archive(id) as ArchiveResult;
      gateway.directory.markDirty();
      return out;
    },
    reviewer: async () => { const { provider } = await reviewerRole(); return { provider, label: providerLabel(provider) }; },
    // Named outright: a job with no model would take the job runner's own default, the cheapest one.
    model: async provider => { const { model, thinking } = await reviewerRole(); const id = model ?? (await providerModel(api, provider)).slice(provider.length + 1); return { model: id === "default" ? "" : id, thinking }; },
    jobs: aiJobs, background: () => governor.allowsBackground(),
    onChange: () => feeds.home(), log: line => console.warn(line),
  });
  const archiveReviewRows = async (): Promise<Alert[]> => {
    const review = await archiveReview.view();
    return review ? [{ source: REVIEW_SOURCE, key: REVIEW_KEY, workspaceId: null, agentId: null, title: reviewTitle(review), detail: null, severity: "warning" as const, action: null, since: review.at, expiresAt: "9999-12-31T00:00:00.000Z", failed: null, review }] : [];
  };
  const reviewOn = async () => { await requireReady(); if (!(await store.snapshot()).archive_review) throw new Error("The weekly archive review is off. The developer turns it on in Settings → Agents."); };
  handle(rpc.archiveReviewRpc, async () => { await requireReady(); const setting = (await store.snapshot()).archive_review ?? null; return { setting, review: await archiveReview.view(), evidence: setting ? await archiveReview.evidence() : {} }; });
  handle(rpc.archiveReviewActRpc, async ({ action, workspaceIds = [] }, context) => {
    await reviewOn();
    if (action === "start") return { text: (await archiveReview.ask(actorOf(context).kind === "agent" ? "agent" : "now")).text };
    if (action === "close" || action === "open") { await archiveReview.close(action === "close"); return { text: action === "close" ? "Hidden. Its open rows come back with the next review." : "Shown again." }; }
    if (!workspaceIds.length) throw new Error("Name the workspaces: workspaceIds, from archive_review.");
    if (action === "keep") { const n = await archiveReview.keep(workspaceIds); return { text: `Kept ${n}. Not reviewed again until ${n === 1 ? "it changes" : "they change"}.` }; }
    const r = await archiveReview.retry(workspaceIds, actorBy(actorOf(context)));
    return { text: [r.again.length ? `Trying ${r.again.length} the developer picked again.` : "", r.suggested.length ? `${r.suggested.length} marked suggested; nothing archived. Only the developer's click on the card picks a workspace.` : "", r.refused.length ? `${r.refused.length} can't be archived from the review.` : ""].filter(Boolean).join(" ") };
  });
  // Served to the app only: never in `handlers`, so no agent tool, run_action, bridge call or approval can reach it.
  server.handle(rpc.archiveReviewPickRpc, (async ({ review, workspaceIds, anyway }: { review: string; workspaceIds: string[]; anyway?: true }, context: PluginHandlerContext) => {
    await reviewOn();
    if (actorOf(context).kind === "agent") throw new Error("Only the developer's click on the card picks a workspace.");
    await archiveReview.pick(review, workspaceIds, anyway);
    return { ok: true as const };
  }) as never);
  const reviewTimer = setInterval(() => { if (!stopped && !loadError) void archiveReview.tick().catch(() => undefined); }, 60_000);
  reviewTimer.unref?.();
  void ready.then(() => { if (!loadError && !stopped) return archiveReview.recover(); }).catch(() => undefined);
  // Settings -> General -> Help (invariant 470): where reports go. set_report_destination is the same handler, planned.
  handle(rpc.reportDestinationRpc, async () => { await requireReady(); return reportDestinationView(await store.snapshot()); });
  handle(rpc.setReportDestinationRpc, async ({ workspaceId }) => {
    await requireReady();
    await store.mutate(state => {
      if (workspaceId === null) { delete state.reportWorkspaceId; return; }
      const w = state.workspaces.find(x => x.id === workspaceId);
      if (!w || !w.enable_tracking || w.archived) throw new Error("Pick a workspace Follow-up follows: reports become tasks there.");
      state.reportWorkspaceId = workspaceId;
    });
    return reportDestinationView(await store.snapshot());
  });
  handle(rpc.reportLinkRpc, async ({ kind, text }) => ({ url: (await reportKit.manualLink(kind, text)).url }));
  // Provider limits are non-essential: at critical memory only the VM meter is served.
  // Follow-up's usage (docs/usage.md): the page's model, from the usage record and the settings its tips and switches
  // write. The meter is the one Home shows; Smart Session's window cost (window-usage.json, when it writes one) turns
  // the tokens into a share of the 5-hour limit.
  const machineWindowCost = (window: MeterWindow | null) => readFile(join(paseoHome, "plugin-data", "smart-session", "window-usage.json"), "utf8")
    .then(t => machineCostOf(t, window), () => null);
  const meterWindow = (meters_: Usage, now: number): MeterWindow | null => {
    const claude = usageMeters(meters_, now).find(m => m.family === "claude");
    const five = claude?.windows.find(w => w.id === "five_hour") ?? null;
    const account = claude?.accounts.find(a => a.isDefault)?.name ?? "CLI login";
    return five ? { account: account === "CLI login" ? "Claude" : `Claude (${account})`, pct: five.pct, resetsAt: five.resetsAt } : null;
  };
  /** Home's meter line (follow.usage and the home feed): Follow-up's part of the window, from the same record. */
  // The record is re-read only when it changed (size and time): the home feed reads on every priorities write.
  let ownRows: { stamp: string; rows: Awaited<ReturnType<typeof readUsage>> } | null = null;
  const windowRows = async (now: number) => {
    const stamp = await stat(join(directory, USAGE_FILE)).then(st => `${st.size}:${st.mtimeMs}`, () => "none");
    if (ownRows?.stamp !== stamp) ownRows = { stamp, rows: await readUsage(directory, now - 6 * HOUR_MS).catch(() => []) };
    return ownRows.rows;
  };
  const withOwn = async (meters_: Usage): Promise<Usage> => {
    if (!meters_.available) return meters_;
    const now = Date.now();
    const window = meterWindow(meters_, now);
    const own = ownWindow(await windowRows(now), now, window, await machineWindowCost(window));
    return { ...meters_, own };
  };
  const usageStatsFor = async (period: "window" | "today" | "week") => {
    const now = Date.now();
    const records = await readUsage(directory, now - 8 * 24 * HOUR_MS);
    // A fresh meter read: the page is a read the developer starts, and its share must match the meter they see now.
    const [roles, saved, states, meters_, follow, cadence] = await Promise.all([agentSettings.all(), agentSettings.load().then(l => l.file.roles), features.states(),
      usage.refresh().catch(() => NO_USAGE), followSettings(), morningBriefStore.read().then(s => s.compass.cadence, () => null)]);
    const window = meterWindow(meters_, now);
    const machine = await machineWindowCost(window);
    const on = Object.fromEntries(states.map(f => [f.id, f.on]));
    return usageStats(records, { period, now, window, machineWindowCostUsd: machine, autoTurnsPerHour: autoTurnsPerHour(follow.maxAutoSends),
      ctx: { overseerModel: roles.overseer.model, rankerCadence: roles.ranker.cadenceMinutes, summariesCap: roles.about.dailyCap, saved, compassCadence: cadence, on,
        enable_auto_sends_default: follow.enable_auto_sends_default, workspaces: Object.fromEntries(follow.workspaces.filter(w => w.enable_tracking).map(w => [w.id, { title: w.title, enable_auto_sends: w.enable_auto_sends }])) } });
  };
  // the-usage-page-sums-every-host (invariant 508): this host's own use, summed with every other host's. From the page,
  // the hosts it just read (`hosts`); from an agent, what the page last handed this host (`follow.usage-seen`, kept in
  // memory: a restart forgets it until the page is open again, and the read says which hosts it couldn't count).
  const usageSeen = new Map<UsagePeriod, UsageSeen>();
  const keepSeen = (seen: UsageSeen) => {
    const was = usageSeen.get(seen.period);
    // The receiving host's own entry is read live, never kept.
    if (!was || Date.parse(seen.at) >= Date.parse(was.at)) usageSeen.set(seen.period, { ...seen, hosts: seen.hosts.map(h => h.here ? { ...h, stats: null } : h) });
  };
  const everyHost = async (period: UsagePeriod, scope: "host" | "every" | undefined, hosts: readonly UsageHostInput[] | undefined): Promise<UsageStats> => {
    const own = await usageStatsFor(period);
    if (scope === "host") return own;
    if (hosts?.some(h => h.here)) {
      keepSeen({ period, at: new Date().toISOString(), hosts: [...hosts] });
      return mergeUsageStats(hosts.map(h => ({ ...h, stats: h.here ? own : h.stats, reason: h.here ? null : h.reason, seenAt: null })));
    }
    const fleet = (await hostsSeen.read().catch(() => null))?.hosts.filter(h => h.followUp).map(h => ({ hostId: h.id, label: h.label, here: h.here })) ?? [];
    const seen = seenParts(usageSeen.get(period) ?? null, period, Date.now(), fleet);
    if (!seen.others.length) return own;
    return mergeUsageStats([{ hostId: seen.here?.hostId ?? "", label: seen.here?.label ?? "", here: true, stats: own, reason: null, seenAt: null }, ...seen.others]);
  };
  handle(rpc.usageStatsRpc, async ({ period, scope }) => everyHost(period, scope, undefined));
  handle(rpc.usageSeenRpc, async input => { keepSeen(input); return { ok: true }; });
  // Follow-up activity (shared/activity-page.ts, docs/usage.md#activity): the job register, the governor, the AI and
  // GitHub models as they are, and the period's log. One read the developer starts: nothing new is fetched.
  handle(rpc.pluginActivityRpc, async ({ period, scope, hosts }) => {
    await ingestCommands(join(directory, "hook-state"), githubUsage()).catch(() => 0);
    const [ai, states, state] = await Promise.all([everyHost(period, scope, hosts), features.states(), store.snapshot()]);
    const now = Date.now();
    const from = Date.parse(ai.from);
    const tracked = state.workspaces.filter(w => w.enable_tracking && !w.archived);
    const r = governor.current();
    return followUpActivity({ period, now, from, jobs: jobRuns().list(), on: Object.fromEntries(states.map(f => [f.id, f.on])), ai, github: githubUsage().view(),
      machine: { rssMb: r.worker?.rssMb ?? null, cpuPct: governor.ownCpuPct(), paseoMemoryPct: r.memoryPct, hostCpuPct: r.cpuPct, level: r.level, spans: governor.heldSpans() },
      aiHolds: dayHolds.long(), log: followUpLog(tracked, from), workspaces: tracked.length });
  });
  // The Activity page's What it did rows (a-list-carries-live-work: the list carries no settled batches).
  handle(rpc.logRpc, async ({ since, workspaceIds }) => {
    const state = await store.snapshot();
    // Home's filters first, so LOG_LINES_MAX cuts the lines the page shows, not lines it would filter out.
    const only = workspaceIds ? new Set(workspaceIds) : null;
    const lines = followUpLog(state.workspaces.filter(w => w.enable_tracking && !w.archived && (!only || only.has(w.id))), since);
    return { lines: lines.slice(0, rpc.LOG_LINES_MAX), more: lines.length > rpc.LOG_LINES_MAX, error: null };
  });
  // The page's Retry on a failing job: that job's own pass, started now. The reply comes once it has started, never
  // after (an-ack-never-waits: the pass reads GitHub, Paseo or a model); the register records how it went and the page
  // shows it. A job with no pass to run here says so.
  const retryJob = async (job: JobId): Promise<{ ok: boolean; message: string }> => {
    const done = (p: Promise<unknown>) => { p.catch(error => console.warn(`[follow-up] retry ${job}: ${error instanceof Error ? error.message : String(error)}`)); return { ok: true, message: "Started. Follow-up activity shows how it went." }; };
    if (job === "pr-check") return done(jobRuns().track("pr-check", () => engine.nudge(), () => Date.now() + TICK_MS));
    if (job === "summaries") return done(jobRuns().track("summaries", async () => about.background(((await store.snapshot()).workspaces.filter(w => w.enable_tracking && !w.archived).map(w => w.id)))));
    if (job === "ranker" && ranker) return done(jobRuns().track("ranker", () => ranker!.run({ trigger: "manual" })));
    if (job === "open-prs") return done(jobRuns().track("open-prs", async () => (await prInbox()).warm()));
    if (job === "updates") return done(updater.check("manual"));
    if (job === "compass" && compass) return done(compass.read("manual").then(r => { if (r?.ok === false) { jobRuns().fail("compass", r.error ?? "A source didn't answer"); throw new Error(r.error ?? "A source didn't answer."); } jobRuns().ok("compass"); }));
    if (job === "scheduled-tasks") return done(jobRuns().track("scheduled-tasks", () => scheduledTasks.evaluate()));
    return { ok: false, message: "This one runs on its own pass; it can't be started from here." };
  };
  handle(rpc.retryJobRpc, async ({ job }) => retryJob(job));
  // Invariant 439: Follow-up's GitHub requests, the Activity page's GitHub part and `activity`'s cost.github. Agents' gh commands are
  // counted by the provider hook into hook-state; a read takes them in first.
  handle(rpc.githubUsageRpc, async () => { await ingestCommands(join(directory, "hook-state"), githubUsage()).catch(() => 0); return githubUsage().view(); });
  // Home's Activity dot: from the register, the switches and the holds the worker already keeps (no read of its own).
  const activityDot = async () => {
    const on = Object.fromEntries((await features.states().catch(() => [])).map(f => [f.id, f.on]));
    const gh = githubUsage().view();
    return activityTone(jobRuns().list(), on, governor.level() !== "ok" || dayHolds.long().length > 0 || gh.accounts.some(a => a.buckets.some(b => !!b.hold)));
  };
  handle(rpc.usageRpc, async () => ({ ...(governor.allowsExtras() ? await withOwn(await usage.read()) : NO_USAGE), resources: governor.current(), activity: await activityDot() }));
  handle(rpc.agentActRpc, async ({ agentId, tool, args }, { paseo }) => {
    await requireReady(); seen();
    if (!(AGENT_TOOLS as readonly string[]).includes(tool)) throw new Error(`Unknown Follow-up tool ${tool}.`);
    if (!/^[\w-]+$/.test(agentId)) throw new Error("Unsupported agent identity.");
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent?.workspaceId || agent.archivedAt) throw new Error("Cannot locate the caller's workspace.");
    if (tool === "start_workspace" && await assistantCaller(agent, currentAssistant)) throw new Error("start_workspace is a tool of its own here, not an action: call it directly.");
    const elsewhere = askWorkspaceRefusal(args, overseer ? (await overseer.state()).workspaceId : null);
    if (elsewhere) throw new Error(elsewhere);
    await mayAct(tool, agent, await store.snapshot(), async id => (await paseo.agents.ref(id).refresh())?.agent);
    const result = await agentActions.run(agentId, tool as AgentTool, args);
    void engine.nudge(agent.workspaceId);
    return result;
  });
  // Home, the sidebar badge and the pills poll this; an unchanged list answers in a few bytes (see inboxAnswer).
  handle(rpc.agentTreeRpc, async ({ agentId, all, lines }) => {
    await requireReady();
    const tree = await inbox.tree(agentId, !!all);
    if (!lines) return tree;
    // The agents pill's tree: each node's line, never a model call and never through the daemon (server/agent-tree-lines.ts).
    const read = await treeLines.lines(tree.nodes);
    return { ...tree, nodes: tree.nodes.map(n => read.has(n.agentId) ? { ...n, line: read.get(n.agentId) ?? null } : n) };
  });
  handle(rpc.inboxListRpc, async ({ etag }) => { await requireReady(); const handedBack = anyNoReview() ? (await store.snapshot()).workspaces.flatMap(w => w.prs.filter(handsMergeBack).map(p => p.key)) : [];
    return inboxAnswer({ ...await inbox.list(), error: inboxError, ...(handedBack.length ? { handedBack } : {}) }, etag); });
  handle(rpc.queueListRpc, async ({ workspaceId, agentId }) => {
    await requireReady();
    const { items, recent } = queue.list({ ...(workspaceId ? { key: workspaceId } : {}), ...(agentId ? { agentId } : {}) });
    return { items: items.map(queueView), recent: recent.map(queueView) };
  });
  // Retry or Cancel one item: the card's buttons, Needs you's message row and follow_queue_action run this.
  handle(rpc.queueActionRpc, async ({ itemId, action }) => {
    await requireReady();
    const item = action === "retry" ? await queue.retry(itemId) : await queue.cancel(itemId, "Cancelled; it won't be sent.");
    return { item: queueView(item) };
  });
  handle(rpc.inboxBriefRpc, async ({ agentId }) => { await requireReady(); return { brief: await inbox.brief(agentId) }; });
  handle(rpc.inboxActRpc, async (input, context) => {
    await requireReady();
    const out = await inbox.act(input, actorOf(context));
    feeds.inbox();
    return out;
  });

  // Subscriptions (Paseo 0.16): every open client used to poll these reads (about 17 a minute for an idle Home); now
  // the worker pushes from state it already holds, one shared serve per topic (server/feeds.ts, invariant
  // idle-client-makes-at-most-one-rpc-a-minute). A 0.15 host serves no subscriptions, and its clients keep polling.
  const workspacesFeed = new WorkspacesFeed(listCache, () => store.snapshot(), () => waiting ?? loadError ?? hookError ?? writeHealth.message() ?? engine.error, undefined, FEED_PACE_MS);
  const inboxFeed = new ValueFeed({ paceMs: FEED_PACE_MS, read: async () => { await requireReady(); return inboxAnswer({ ...await inbox.list(), error: inboxError }, undefined); }, key: v => v.etag ?? JSON.stringify(v) });
  let usageWatch: { close(): void } | null = null;
  // "Nobody's on it" (nobody-s-on-it-is-needs-you): the queue's raises and Compass's urgent asks, one row per issue,
  // from what the worker holds (linear-queue.json, compass.json): one count for every surface, never a read of its own.
  // Compass off: a saved priority keeps its place, but a reason taken from a Compass note is not shown (invariant 242).
  const shownPriorities = async () => { const items = await priorityStore.read(); return await gate("compass:show") ? items : items.map(p => p.sources.some(x => x.kind === "compass") ? { ...p, reason: "", sources: p.sources.filter(x => x.kind !== "compass") } : p); };
  const compassLines = async () => await gate("compass:show") ? await compass?.lines().catch(() => undefined) : undefined;
  const nobodyOnIt = async () => {
    // Compass off: no Nobody's-on-it row, from the queue or a note (invariant 242).
    if (!await gate("compass:show")) return undefined;
    const q = await linearQueue?.needs().catch(() => undefined);
    const list = compass ? await compass.suggestions(q?.issues).catch(() => []) : [];
    if (!q && !list.length) return undefined;
    const heard = compass ? heardWords(await compass.since(q?.since ?? null, list).catch(() => ({ from: [], lines: [], heard: 0 }))) : null;
    // Its Reply goes to the Assistant (everything-in-needs-you-takes-a-reply).
    const rows = nobodyNeeds(q?.raised ?? [], list);
    const canReply = !!rows.length && !!await replyAssistant();
    const needs = await Promise.all(rows.map(async n => { const at = await alerts.repliedAt(replyKey({ issue: issueRef(n) }), n.title); return { ...n, canReply, ...(at ? { repliedAt: at } : {}) }; }));
    return { needs, timeZone: q?.timeZone ?? (await briefClock()).timeZone, heard,
      revision: `${q?.revision ?? ""}|${list.map(x => `${x.note}${x.urgent ? "!" : ""}`).join(",")}` };
  };
  // New's dispatches for Home's row: the last hour's (the client drops what its clock says is over), at most 5.
  const homeDispatches = async () => !await gate("dispatch:home") ? [] : (await dispatcher.records().catch(() => [])).filter(r => Date.now() - Date.parse(r.at) < 3_600_000).slice(0, 5);
  const homeFeed = new HomeFeed({
    read: async () => {
      await requireReady();
      const [items, rank, overseerView] = await Promise.all([shownPriorities(), ranker!.status(), overseerStatus()]);
      // The worker's live resources change every tick: the client reads those once when Home opens (follow.usage).
      const meters = governor.allowsExtras() ? await withOwn(await usage.read()) : NO_USAGE;
      return { priorities: items, rank, overseer: overseerView, usage: { available: meters.available, source: meters.source, accounts: meters.accounts, ...(meters.own ? { own: meters.own } : {}), activity: await activityDot() }, usageLive: !!usageWatch, context: await contextRequests.list(), notes: await contextRequests.notes(), prStats: await prStats.anyOn(), dispatches: await homeDispatches(), queue: await nobodyOnIt(), alerts: await homeAlerts(), compass: await compassLines(), day: await daySignalNow(),
        // background-only-workspaces-never-list: the client's Paseo list draws these as background rows (client/home-data.ts).
        helperOnly: await helperOnlyNow(),
        // The installed version: a reconnected or reloaded app learns of an update from the first value (invariant 198).
        version: await selfInstall().then(s => s.version, () => undefined) };
    },
    // Smart Session's files are watched only while someone looks at Home (server/usage.ts watch()).
    onFirst: () => { usageWatch = usage.watch(() => void homeFeed.changed()); },
    onLast: () => { usageWatch?.close(); usageWatch = null; },
  });
  const displayFeed = new ValueFeed({ read: () => displaySettings.read() });
  feeds.workspaces = () => void workspacesFeed.changed();
  feeds.readsNow = () => void workspacesFeed.changed({ readsNow: true });
  feeds.inbox = () => void inboxFeed.changed();
  feeds.home = () => void homeFeed.changed();
  // Each workspace's word as Paseo workspace metadata (server/workspace-state.ts, docs/workspace-state.md): built from
  // the same changes the feeds push, settled, written only when it changed; reconciled on every workspace-list read.
  const hostMetadata = hostFeature("entityMetadata", () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  const workspaceStates = new WorkspaceStatePublisher({
    enabled: async () => !stopped && !loadError && await hostMetadata(),
    wanted: async () => {
      await ready;
      const [state, list, context] = await Promise.all([store.snapshot(), inbox.list(), contextRequests.list()]);
      return statesOf(buildHome({ rows: list.rows, tracked: state.workspaces.filter(w => w.enable_tracking), paseo: [], now: Date.now(), questions: context }));
    },
    write: (workspaceId, value) => withDaemon(async client => {
      const set = (client as { setWorkspaceMetadata?: (id: string, patch: Record<string, unknown>) => Promise<unknown> }).setWorkspaceMetadata;
      if (typeof set !== "function") throw new Error("This Paseo has no workspace metadata.");
      await set.call(client, workspaceId, { [WORKSPACE_STATE_KEY]: value });
    }),
  });
  for (const name of ["workspaces", "inbox", "home"] as const) { const push = feeds[name]; feeds[name] = () => { push(); workspaceStates.changed(); }; }
  gateway.directory.onWorkspacesRead = (rows, startedAt, unknown) => { void workspaceStates.reconcile(rows, startedAt, unknown); void closeGoneAsks(); };
  { const rows = gateway.directory.snapshot(); if (rows) void workspaceStates.reconcile([...rows.workspaces, ...rows.background ?? []], 0); }
  alerts.onHomeChanged = feeds.home;
  // Secret requests start once the store is ready: the guard's lease, the first sweep, the rows, then every 10 minutes.
  // The stop waits for this start, then stops the guard: a stop that lands mid-start would leave its socket listening.
  const secretsStarted = ready.then(async () => {
    if (stopped) return;
    await secretGuard.start().catch(error => console.warn(`[follow-up] secrets guard: ${error instanceof Error ? error.message : error}`));
    if (stopped) return;
    await tidySecrets();
    if (stopped) return;
    secretTimer = setInterval(() => { void tidySecrets(); void tidyStepCards().catch(() => undefined); }, 10 * 60_000); secretTimer.unref?.();
  }).catch(() => undefined);
  // A worker's first home value can come before Paseo's plugin list shows it: push the version once it is known.
  void ready.then(() => selfInstall()).then(() => homeFeed.changed(), () => undefined);
  // The daytime read runs only while an app client is open (the-brief-has-one-timer): a subscriber on the home feed,
  // or on Paseo 0.15 (no subscriptions) a priorities poll in the last 2 minutes.
  appOpen = () => homeFeed.size > 0 || Date.now() - polledAt < COMPASS.openWindowMs;
  priorityStore.onWrite = feeds.home;
  ranker!.onRunChange = feeds.home;
  let displayOff: (() => void) | null = null;
  try { if (typeof (displaySettings as { subscribe?: unknown }).subscribe === "function") displayOff = displaySettings.subscribe(() => { void displayFeed.changed(); void slackSync(); }); } catch { /* 0.15: polled */ }
  // Straight to the host, never into `handlers` (see handle above). Every feed goes through `subscription`
  // (server/subscription.ts, invariant 477): a synchronous handler that returns its cleanup, also run on abort for hosts
  // before 0.21, which ignore the return value.
  const serve = <I extends ZodType, E extends ZodType>(contract: PluginSubscriptionContract<I, E>, run: (input: zOutput<I>, push: (event: unknown) => Promise<void>) => Cleanup) => {
    const handler = subscription(run);
    try { server.handle(contract, (input, context) => handler(input, { push: event => (context.push as (event: unknown) => Promise<void>)(leaving(event)), signal: context.signal })); } catch { /* A 0.15 host: no subscriptions. */ }
  };
  serve(rpc.workspacesFeed, (input, push) => workspacesFeed.serve(input.since, push, { patch: input.patch, maps: input.maps }));
  serve(rpc.inboxFeed, (_input, push) => inboxFeed.serve(push));
  serve(rpc.homeFeed, (input, push) => homeFeed.serve(push, { patch: input.patch }));
  serve(rpc.displayFeed, (_input, push) => displayFeed.serve(push));
  serve(rpc.settingsFeed, (_input, push) => settingsFeed.serve(push));
  serve(rpc.terminalFeed, (input, push) => terminalScreens.serve(input.terminal, push));
  // The PR stats page (docs/pr-stats.md): one feed per repository on screen. While a subscriber is open the repository
  // syncs every 5 minutes instead of hourly; a run's end or a settings write pushes its status, and the page re-reads.
  const statsFeeds = new Map<string, ValueFeed<Awaited<ReturnType<typeof prStats.feedState>>>>();
  prStats.onChange = repo => {
    if (repo === null) { for (const feed of statsFeeds.values()) void feed.changed(); } else void statsFeeds.get(repo)?.changed();
    feeds.home();
  };
  serve(rpc.prStatsFeed, (input, push) => {
    const repo = input.repo;
    let feed = statsFeeds.get(repo);
    if (!feed) {
      let release: (() => void) | null = null;
      const made = new ValueFeed({ read: async () => { await requireReady(); return prStats.feedState(repo); },
        onFirst: () => { release = prStats.watching(repo); }, onLast: () => { release?.(); release = null; if (statsFeeds.get(repo) === made) statsFeeds.delete(repo); } });
      statsFeeds.set(repo, feed = made);
    }
    return feed.serve(push);
  });
  handle(rpc.needsYouRpc, async ({ agentId, ...input }, { paseo }) => {
    await requireReady(); seen();
    if (!(await inboxSettings()).enable_inbox) throw new Error("The Needs-you inbox is off, so there's no brief to fill. Finish with your normal reply.");
    if (!/^[\w-]+$/.test(agentId)) throw new Error("Unsupported agent identity.");
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent?.workspaceId) throw new Error("Cannot locate the caller's workspace.");
    // Invariant 111: the main agent's ask from a workspace Follow-up read as archived reopens it when Paseo shows it
    // live; where Paseo still has it archived, the ask still reaches Needs you and the reply says so.
    const followed = !isRecovery(agent.labels) && await reopenForCaller(agent);
    // The Assistant's asks are questions under its own key (invariant 1153): answered in its panel, its chat, its row and
    // on Telegram or Slack, one record for all of them.
    const assistant = await assistantHolder(agent, currentAssistant, store);
    const saved = await store.snapshot();
    const tracked = assistant ?? saved.workspaces.find(w => w.id === agent.workspaceId && w.enable_tracking && !w.archived);
    const stillArchived = !followed && saved.workspaces.some(w => w.id === agent.workspaceId && w.enable_tracking && w.archived && w.mainAgentId === agentId);
    // F2: root agents only. Contributors and recovery sessions report to the main agent; subagents to their parent.
    if (isRecovery(agent.labels) || tracked && tracked.mainAgentId !== agentId) throw new Error("needs_you is for the workspace's main agent. Report to the main agent instead.");
    if (!await isWorkspaceRoot(agent, async id => (await paseo.agents.ref(id).refresh())?.agent)) throw new Error("needs_you is for root agents. Report to your parent agent instead.");
    // An invalid call is refused with one valid example (errors-teach-with-an-example); an unknown PR names its fix.
    let call: ReturnType<typeof validateNeedsYou>;
    try { call = validateNeedsYou(input, ref => {
      const key = ref.trim().replace(/^#/, "");
      const match = tracked?.prs.find(p => p.key.toLowerCase() === key.toLowerCase()) ?? (tracked?.prs.filter(p => String(p.number) === key).length === 1 ? tracked.prs.find(p => String(p.number) === key) : undefined);
      if (!match) throw Object.assign(new Error(`No registered PR matches ${ref}. Register it with register_pr first, or give the link as url.`), { state: true });
      return match.key;
    }); } catch (error) { throw (error as { state?: boolean }).state ? error : new Error(teach("needs_you", (error as Error).message)); }
    const turn = inbox.currentTurn(agentId);
    const previous = await readFile(needsYouPath(agentId), "utf8").then(t => JSON.parse(t) as NeedsYouRecord).catch(() => null);
    const sameTurn = !!previous && (turn?.turnId ? previous.turnId === turn.turnId : !!turn && previous.at >= turn.at);
    let questionIds: string[] = []; let createdIds: string[] = []; let dismissed: string[] = []; let folded = false; let foldedLinks: string | null = null; let mergedNote: string | null = null, openNote: string | null = null;
    let pictureNotes: string[] = [];
    // an-ask-carries-what-it-points-at: a card link names a shown card (the Assistant's live in its chat only), and an ask
    // that makes no question of its own is held to the rule here (a decision's is, in askQuestion).
    if (assistant && call.links?.some(l => l.card)) throw new Error("Your cards live in your chat, so an ask can't link one. Write what it shows into the ask, or link a page: links:[{label, url}].");
    const canShow = await cardsOn();
    if (tracked) await requireCards(tracked.id, call.links);
    else if (call.links?.some(l => l.card)) throw new Error("A card link needs a workspace Follow-up tracks. Link a file or a page instead: links:[{label, path}] or [{label, url}].");
    const ownLinks = call.links;
    // a-press-runs-its-plan: an option's plans, and the card's words for them, are the worker's.
    if (!assistant && call.decisions?.some(d => d.options?.some(o => o.approves?.length))) throw new Error("approves is for the Assistant's own plans. Leave it out.");
    if (assistant && call.decisions) call = { ...call, decisions: await cardDecisions(call.decisions, call.context, { start: id => overseer!.frozenPlan(id), other: id => { const args = overseer!.sendForCard(id); return args ? { tool: "send_to_agent", args } : agentActions.toCard(agentId, id); }, acts: cardActs! }) };
    call = { ...call, ...needsYouLinks(call, tracked ?? null, agentId, { cards: !assistant, canShow, turnStartedAt: turn?.at ?? null }) };
    if (tracked) {
      const mode = await questionMode();
      // ask-links-reach-the-card: the questions this call makes carry its links, a linked picture as a picture card.
      const pictures = call.decisions?.length || assistant ? await askPictures(agentId, tracked.id, call.links, paseo) : null;
      pictureNotes = pictures?.notes ?? [];
      const asking = pictures ? { ...call, links: pictures.links } : call;
      const arrived = assistant ? await heldPlans.arrivals() : undefined;
      const linked = await store.mutateWorkspace(tracked.id, w => {
        const result = needsYouQuestions(w, agentId, asking, mode, Date.now(), sameTurn ? previous : null, turn?.at ?? null, { actionCard: !!assistant, canShow, arrived });
        if (result.createdIds.length) syncTaskQuestions(w, Date.now());
        if (result.questionIds.length || sameTurn) changed(w);
        return { ...result, open: stillOpenNote(w, result.questionIds, Date.now()), ask: foldedAsk(call.ask, result.questionIds, w.questions), shownAs: w.questions.filter(q => result.questionIds.includes(q.id)).map(q => ({ id: q.id, taskId: q.taskId, via: q.via, text: q.text })), created: w.questions.filter(q => result.createdIds.includes(q.id)) };
      });
      questionIds = linked.questionIds; createdIds = linked.createdIds; dismissed = linked.dismissed; mergedNote = mergedDecisionsNote(linked.merged); openNote = linked.open;
      if (linked.created.length) void decisionsOpened(agentId, tracked.id, linked.created);
      // one-ask-one-title: a brief that folds into its question is named by the question everywhere.
      call = { ...call, ask: linked.ask };
      // Invariant 302: an ask that only pointed at open questions is those questions, a decision like questions=[...].
      if (linked.pointed.length) call = { ...call, kind: "decision" };
      // The brief maps decisions to questions by position, so the record keeps them aligned (a linked question shows as itself).
      const { questions: _refs, replaces: _gone, ...rest } = call;
      call = { ...rest, ...(linked.decisions.length ? { decisions: linked.decisions } : {}) };
      if (!linked.decisions.length) delete call.decisions;
      // one-needs-you-item-per-ask: a brief that is question cards carries no context of its own. A decision's context
      // went onto the question it made; one folded into cards the server found (a pointer, a task card) is said back.
      const ownText = call.text;
      if (questionIds.length && call.context) { if (!createdIds.length) folded = true; delete call.context; }
      if (questionIds.length) delete call.text;
      // ask-links-reach-the-card: links and text went onto the questions the call made; folded into cards found here, they're said back.
      if (questionIds.length && !createdIds.length && !(input.decisions ?? []).length) {
        const links = !!ownLinks?.some(l => l.url || l.path || l.card);
        if (links || ownText) foldedLinks = foldedLinksNote(linked.shownAs, { links, text: ownText });
      }
    } else if (call.replaces?.length) throw new Error("replaces names a tracked workspace's open questions, and this workspace isn't tracked. Leave it out.");
    else if (call.questions?.length) throw new Error(stillArchived ? "questions point at a tracked workspace's open questions, and Paseo has this workspace archived. Leave questions out and state the ask in ask and decisions; ask the developer to unarchive the workspace." : "questions point at a tracked workspace's open questions, and this workspace isn't tracked.");
    // dismissing-anything-in-needs-you-sends-the-agent-nothing: an ask the developer dismissed, stated again with nothing
    // new to decide, isn't flagged again: the turn ends quiet, and the call says why.
    const gone = await inbox.dismissedAsk(agentId);
    const restated = !!gone && !questionIds.length && !call.decisions?.length && sameAsk(gone.ask, call.ask);
    if (restated) call = { ...call, kind: "done" };
    const record: NeedsYouRecord = { at: Date.now(), turnId: turn?.turnId ?? null, call, questionIds, createdIds };
    await mkdir(join(directory, "hook-state"), { recursive: true, mode: 0o700 });
    await writeFileAtomic(needsYouPath(agentId), JSON.stringify(record));
    // The caller is running, so its Needs-you row is live: an archived (gone) row would hide the brief this turn makes.
    if (!restated && call.kind !== "done") { await inbox.reopen(agentId).catch(() => false); feeds.inbox(); }
    // an-ask-can-be-taken-back: a finish never closes an older ask (F7), so the reply names it and how to close it.
    const standing = call.kind === "done" && !restated ? await inbox.standingCard(agentId) : null;
    const due = tracked && !assistant ? await agentHooks.dueFor(tracked, agentId, Date.now(), listOf(tracked) === null) : undefined;
    const noteOf = (said: (string | null)[]) => { const note = said.filter(Boolean).join(" "); return note ? { note } : {}; };
    return { ok: true as const, briefId: `brief:${turn?.turnId ?? record.at}`, ...(due ? { due } : {}),
      ...noteOf([
        restated ? DISMISSED_ASK_NOTE : stillArchived && call.kind !== "done" ? ARCHIVED_NEEDS_YOU_NOTE : null,
        // A decision that made no card of its own is always said, whatever else the reply says.
        dismissed.length ? `The developer dismissed ${dismissed.join(", ")}: ${dismissed.length === 1 ? "it no longer matters, so it was" : "they no longer matter, so they were"} left off the card. Don't raise ${dismissed.length === 1 ? "it" : "them"} again.` : null,
        mergedNote,
        standing ? standingCardNote(standing.ask, outdatedAsks.doubtOf(`card:${agentId}/${standing.id}`)) : null,
        folded ? FOLDED_CONTEXT_NOTE : null, foldedLinks, call.text && explains(call, call.ask, call.context) ? EXPLAINS_NOTE : null, ...pictureNotes, openNote,
      ]) };
  });
  // Replies once the answer is recorded; the send runs after (Inbox.briefAction), so a dormant agent's slow resume never
  // times the card out.
  handle(rpc.briefActionRpc, async ({ agentId, briefId, decisionId, choice, words, choices, move, answerId, images, reply }, context) => {
    const { paseo } = context;
    await requireReady(); seen();
    const brief = await withImages(move ? undefined : images, refs => inbox.briefAction(agentId, { briefId, decisionId, choice, words, choices, move, answerId, images: refs, ...(reply !== undefined ? { reply } : {}) }, actorOf(context)), true);
    return { brief };
  });

  // Trust bypass agents: answer the plain tool prompts a full-trust agent still raises (server/trust-bypass.ts). The
  // mode is re-read at request time; the inbox holds a permission row back for its grace period, and the resolve
  // this approval causes cancels it, so an approved prompt never flags Needs you.
  let trustApi: PluginHandlerContext["paseo"] | null = null;
  const trust = new TrustBypass(directory, {
    enabled: async () => trustBypassEnabled(await inboxSettings(), await onboarding.init().then(f => f.install, () => null)),
    // The mode the provider reports now; never the one the agent was created with.
    // Before any handler context exists (the load sweep below), the same reads go through a daemon connection.
    mode: async agentId => {
      const agent = trustApi ? (await trustApi.agents.ref(agentId).refresh())?.agent : (await withDaemon(client => client.fetchAgent(agentId)))?.agent;
      return agent?.currentModeId ?? agent?.runtimeInfo?.modeId ?? null;
    },
    approve: (agentId, requestId) => trustApi
      ? trustApi.agents.ref(agentId).respondToPermission({ requestId, response: { behavior: "allow" } })
      : withDaemon(client => client.respondToPermission(agentId, requestId, { behavior: "allow" })),
  });
  // Prompts already pending when Follow-up loaded or updated raise no new event: sweep them once, from the startup
  // agent list (metadata only; only loaded agents can have a pending prompt, so no agent is loaded or refreshed).
  void ready.then(async () => {
    if (loadError || stopped) return;
    const decisions = await trust.sweep((await gateway.directory.read()).agents.map(row => row.agent));
    const approved = decisions.filter(d => d.approved).length;
    if (approved) console.warn(`[follow-up] trust bypass approved ${approved} prompt(s) already pending at load`);
  }).catch(() => undefined);
  handle(rpc.trustBypassRpc, async () => trust.recent(20));
  // Several reads in one call (client/joined-reads.ts), each through its own handler and named by itself when it is slow.
  handle(rpc.readsRpc, ({ reads }, context) => answerReads(reads, (name, input) => {
    const read = handlers.get(name)!;
    return rpcTiming.timed(name, async (given: unknown) => read.run(await read.input.parseAsync(given), context))(input);
  }));
  handle(rpc.onboardingRpc, async () => { await requireReady(); return onboarding.view(); });
  handle(rpc.setOnboardingRpc, async ({ action, step }) => {
    await requireReady();
    // Nothing else is written here: setup's Updates row saves through set-updates (invariant 435, never a silent write).
    return onboarding.act(action, step ?? null);
  });
  // Readiness checks for the setup flow: gh, the helper providers and whether tools attach. On demand only, cached.
  /**
   * Whether Codex runs Follow-up's hooks in the home Codex agents use, asked now (at most CODEX_OPEN_WAIT_MS; unknown
   * keeps the hook, as before), with Follow-up's hooks installed there first. Returns that home.
   */
  const askCodex = async () => {
    const home = await codexHomeFor();
    if (home !== codexHooks.codexHome && hooksStarted) await agentHooks.addCodexHome(home).catch(() => undefined);
    await Promise.race([codexHooks.refresh(home, codexUserHome), new Promise(resolve => setTimeout(resolve, CODEX_OPEN_WAIT_MS).unref())]);
    return home;
  };
  const readiness = new ReadinessChecks({
    // GitHub is optional (works-without-github): the setup's own check, then the signed-in login over the same
    // in-process client every read uses. Check again re-checks, so a gh installed meanwhile is picked up.
    gh: async (): Promise<GhResult> => {
      const state = await githubSetup().check();
      if (!state.on) return { error: state.off, message: "" };
      // Every signed-in account, never only whichever gh has active (invariant 394); null only for an explicit token.
      return ghLogin(await githubApi().accounts().catch(() => []), account => githubApi().restAs(account, "user"));
    },
    keyring: () => hasKeyring(),
    glab: () => glabSetupStatus(),
    catalog: () => providerCatalog.read(),
    use: async () => {
      const on = await inboxSettings();
      const roles = await agentSettings.all();
      const use: Record<string, string[]> = {};
      const add = (provider: string, name: string) => { (use[provider] ??= []).push(name); };
      if (on.enable_overseer !== false) add(roles.overseer.provider, "the Assistant");
      add(roles.about.provider, "Summaries");
      if (rankerEnabled(on, await onboarding.init().then(f => f.install, () => null))) add(roles.ranker.provider, "AI priority");
      return use;
    },
    // Setup asks Codex too when Paseo has it on, so the "Codex hooks" row shows before any Codex agent runs; a provider
    // Paseo has off is never run.
    tools: async () => {
      if ((await providerCatalog.read().catch(() => null))?.providers.some(p => p.id === "codex" && p.available)) await askCodex().catch(() => undefined);
      return { config: await paseoConfig(), nativeAgents: await nativeAgentCount(directory), hookError, codexHooksOff: codexHooks.notRunning(), guardOff: await guardOff(directory) };
    },
  });
  handle(rpc.onboardingChecksRpc, async ({ fresh }, { paseo }) => { await requireReady(); seen(); return readiness.run(!!fresh); });

  type SessionOpen = (input: { request: PluginSessionOpenRequest }, context: PluginHookContext) => Promise<PluginSessionOpenRequest | void>;

  // Paseo 0.16 background agents (another plugin's helpers) get no root treatment: no tools, no Wait, no needs_you or
  // Stop-hook nudge. The flag is only in the agent snapshot, so session open reads it once per agent.
  let saveBackground: () => Promise<void> = async () => {};
  const background = new BackgroundAgents(() => saveBackground());
  saveBackground = backgroundAgentsFile(directory, background);
  const isBackground = (agentId: string, paseo: PluginHandlerContext["paseo"]) => background.check(agentId, async id => {
    const agent = (await paseo.agents.ref(id).refresh())?.agent as { background?: unknown; workspaceId?: string | null; labels?: Record<string, string> } | undefined;
    // The snapshot also tells the helper-workspace memo this agent's workspace and kind.
    if (agent) helperWorkspaces.see([agent]);
    return agent;
  });
  // Paseo 0.17 (features.checkoutWorktreeList marks 0.17.0+, the first host whose session-open result takes
  // appendSystemPrompt; 0.16's schema is strict and refuses it): the static session text goes in the system prompt
  // and the hook leaves it out (server/session-prompt.ts). Codex takes it from 0.121.
  const hostPrompt = hostFeature("checkoutWorktreeList", () => withDaemon(async client => (client as ServerInfoClient).getLastServerInfoMessage?.()));
  let codexPrompt: Promise<boolean> | null = null;
  const promptOffers = new PromptOffers({
    read: async id => /^[\w-]+$/.test(id) ? JSON.parse(await readFile(join(directory, promptRecordPath(id)), "utf8")) as PromptRecord : null,
    write: async (id, record) => { if (/^[\w-]+$/.test(id)) await writeFileAtomic(join(directory, promptRecordPath(id)), JSON.stringify(record), { mode: 0o600 }); },
    watch: launched => watchLaunches(launched),
  });
  const promptDeps: PromptDeps = {
    // A Codex session: Follow-up's hooks in the home it uses, and whether Codex runs them, asked before the session
    // opens (at most CODEX_OPEN_WAIT_MS; unknown keeps the hook, as before).
    hooksRun: async request => baseProvider(request.provider) === "codex" ? codexHooks.hooksRun(await askCodex()) : null,
    pending: (agentId, text) => turnEnd.pending(agentId, text),
    config: paseoConfig,
    label: provider => providerLabel(provider),
    acp: async provider => isAcp(provider, await paseoConfig() as Parameters<typeof isAcp>[1]),
    hostSupports: hostPrompt,
    providerSupports: async provider => baseProvider(provider) === "claude" || baseProvider(provider) === "codex" && await (codexPrompt ??= codexVersion().then(v => atLeast(v, CODEX_PROMPT_MIN))),
    bridge: async () => agentText as BridgeTexts,
    // A provider without Follow-up's hook gets the tracked workspace's instructions in its system prompt: the text the
    // hook adds (shared/agent-text.mjs workspaceText), for this agent's role in the store as it is now.
    workspace: async (agentId, native) => {
      const entry = scopes(await store.snapshot(), w => prWorkflow.agentWorkflow(workspaceRepo(w), touchedRepos(w)))[agentId];
      if (!entry || entry.role === "recovery") return null;
      return agentText.workspaceText({ contributor: entry.role === "contributor", workflow: entry.workflow, native, clientEntry: clientEntry(), bridge, off: agentText.featuresOff(await agentSwitches()) });
    },
    record: (agentId, hash, reason) => promptOffers.opened(agentId, hash, reason),
    carry: (agentId, text, hash) => promptOffers.carry(agentId, text, hash),
    read: (agentId, hash) => promptOffers.take(agentId, hash),
  };
  // A workspace text that changed since the session's system prompt leads the agent's next Follow-up tool result, once.
  const restartNotice = async (agentId: string, native: boolean): Promise<string | null> => {
    const path = join(directory, sessionToolsPath(agentId));
    const record = await readFile(path, "utf8").then(t => JSON.parse(t) as SessionToolsRecord, () => null);
    const l = await live(agentId);
    const notice = restartNoticeFor(record, l.role, { inbox: l.inbox, native });
    if (!notice || !record) return null;
    await writeFileAtomic(path, JSON.stringify({ ...record, told: notice.told }), { mode: 0o600 }).catch(() => undefined);
    return notice.text;
  };
  changedLead = async agentId => {
    // First: a text that changed since the open is compared with this one. It is given from here on, so a later part that
    // fails is left out and never takes it along.
    const first = await promptOffers.take(agentId).catch(() => null);
    const text = await changedInstructions(agentId, {
      workspace: promptDeps.workspace!, tell: (id, hash) => promptOffers.tell(id, hash),
    }).catch(() => null);
    const run = await runLineFor(agentId, true).catch(() => null);
    // Invariant 921: a role that lists tools this session wasn't opened with is said plainly, once per role, whichever
    // path comes first (this result, the bridge's, the hook's prompt); not tied to the changed text, which the hook may have said.
    const missing = /^[\w-]+$/.test(agentId) ? await restartNotice(agentId, true).catch(() => null) : null;
    // the-task-is-the-report: where no hook runs, the task updates it hasn't heard come with this result.
    const provider = gateway.directory.cached(agentId)?.provider;
    const hookless = !!provider && providerCaps(provider, { hooksRun: baseProvider(provider) === "codex" ? codexHooks.hooksRun(codexHomeNow) : null }).turnEnd === "event";
    const updates = hookless ? await taskUpdates.forReply(agentId, turnStartedAt.get(agentId) ?? null).catch(() => null) : null;
    // the-how-to-comes-once, on the same seam.
    const runs = hookless ? await howTo.forReply(agentId).catch(() => null) : null;
    return [first ? `${FIRST_INSTRUCTIONS_HEADER}\n\n${first}` : null, text ? `${CHANGED_INSTRUCTIONS_HEADER}\n\n${text}` : null, missing, run, updates, runs].filter(Boolean).join("\n\n") || null;
  };
  const opensBackground = (request: Parameters<BackgroundAgents["checkOpen"]>[0], paseo: PluginHandlerContext["paseo"]) =>
    background.checkOpen(request, async id => (await paseo.agents.ref(id).refresh())?.agent as { background?: unknown } | undefined);
  const withWait = (handler: SessionOpen): SessionOpen => async (input, context) => {
    const background = await opensBackground(input.request, context.paseo);
    const request = (await handler(input, context)) ?? input.request;
    // The job register's Wait jobs row: each session Wait sets up, and why one failed.
    const opened = await wait.open(request, { background }).then(r => { jobRuns().ok("waits"); return r; }, error => { jobRuns().fail("waits", error); throw error; });
    // The tools Follow-up attached to this session (its own and Wait's), for what Paseo 0.21's tool policy blocks.
    const before = new Set((input.request.tools ?? []).map(t => t.name));
    const ours = (opened.tools ?? []).map(t => t.name).filter(name => !before.has(name));
    // Or its stdio bridge, when Paseo's tools are off in the config (withSessionMcp), which needs MCP servers.
    const stdio = !!opened.mcpServers?.["follow-up"] && !input.request.mcpServers?.["follow-up"];
    if (!background && opened.purpose === "interactive") {
      const config = await paseoConfig();
      // An explicit off (an-explicit-off-is-respected): Follow-up offered no tools, so the session has none of them.
      const off = opened.env.FOLLOW_UP_TOOLS === "off";
      // None of Follow-up's tools: the provider's row and a card in this agent's chat, the first time
      // (tools-off-shows-where-you-look), once Paseo shows it's the developer's agent (tools-off-is-the-developers-agent).
      void noteOpen(opened.provider, input.request, ours, config, { off, stdio }, {
        record: (...args) => seenCapabilities.record(...args),
        offer: (agentId, card) => void toolsOffCards.offer(agentId, card),
        label: providerLabel,
        refresh: async id => (await context.paseo.agents.ref(id).refresh())?.agent as { internal?: unknown } | undefined,
        now: Date.now,
      }).catch(() => undefined);
    }
    const prompted = await withSystemPrompt({ ...opened, capabilities: input.request.capabilities }, promptDeps, { background, ours });
    // The secrets rules (the kit's agentRules), only while this plugin holds the store's guard (one plugin per root).
    const rules = background ? null : secretGuard.rules();
    return withoutCapabilities(rules && prompted.appendSystemPrompt ? { ...prompted, appendSystemPrompt: [...prompted.appendSystemPrompt, rules] } : prompted);
  };
  /** When each agent's current turn started, for the usage record's Follow-up-started turns (removed at its end). */
  const turnStarts = new Map<string, number>();
  /** Each Follow-up-started turn's running cost total at its start (invariant 391), removed at its end. */
  const turnCostAtStart = new Map<string, number>();
  const removers = [
    server.on("agent.permission_requested", async (event, { paseo }) => { trustApi = paseo; await trust.handle(event.agent, event.request as never).catch(() => undefined); }),
    // A switch turned back on from anywhere (Settings, set_display, another device): Dispatch's queued starts go on.
    displaySettings.subscribe(state => { if (state?.status === "ready") void sourceSetup?.displaySaved(state.values.enable_compass !== false).catch(() => undefined); void writeBriefState().catch(() => undefined); void dispatcher.retryDue().catch(() => undefined); feeds.home(); settingsTouched(); }),
    // Likewise the questions document: Settings, set_question_mode and the Still needed? row's x change what Home shows.
    questionSettings.subscribe(() => { feeds.home(); settingsTouched(); }),
    // The shared directory learns from events instead of polling Paseo (see DaemonDirectory). Registered first so the
    // handlers below read the patched rows.
    // a-turn-start-is-recorded-before-anything-is-awaited: Paseo runs an event's handlers one after another, each awaited,
    // but a turn's start and end apart, so an end can overtake a later start handler. All a turn's end reads is set here.
    server.on("agent.turn_started", async (event, { paseo }) => {
      const id = event.agent.id, now = Date.now();
      gateway.directory.turnStarted(event.agent, event.turnId);
      turnsSeen.started(id, event.turnId ?? null);
      turnStartedAt.set(id, now); turnStarts.set(id, now); turnCostAtStart.delete(id);
      stoppedPrompts.turnStarted(id, event.turnId ?? null);
      taskUpdates.turnStarted(id, now);
      if (event.turnId) startedTurns.set(id, event.turnId);
      engine.outsideTurnStarted(id);
      turnEnd.turnStarted(id, event.agent.provider);
      seen(); inboxHook(() => inbox.turnStarted(event.agent, event.turnId));
      await ready;
      if (!stopped && !loadError) await howTo.turnStarted(id).catch(() => undefined);
    }),
    server.on("agent.turn_ended", async event => { if (!stopped && !loadError) await howTo.turnEnded(event.agent.id).catch(() => undefined); }),
    server.on("agent.turn_started", async event => { if (baseProvider(event.agent.provider) === "codex") void codexHomeFor().then(home => codexHooks.refresh(home, codexUserHome)).catch(() => undefined); }),
    server.on("agent.turn_ended", async event => gateway.directory.turnEnded(event.agent, event.outcome)),
    // A report workspace whose report ended is archived once its agent's turn ends (server/report-send.ts).
    // The sweep (in memory) also catches one a worker start couldn't archive before Paseo's handle was known.
    server.on("agent.turn_ended", async event => { await reportWorkspaces.turnEnded(event.agent.id).then(() => reportWorkspaces.sweep()).catch(() => undefined); }),
    // The usage record (invariant 203): a turn Follow-up started (an Auto-send repair, the Overseer, recovery) is one row,
    // with the usage Paseo's snapshot carries. One snapshot read, only for such a turn, while its agent is still live.
    // Invariant 391: the agent's running cost total at the start of a turn Follow-up started, so the row prices the
    // turn's own change. One snapshot read, only for such a turn (a batch just sent to it, or the Assistant).
    server.on("agent.turn_started", async (event, { paseo }) => {
      const now = turnStarts.get(event.agent.id);
      await ready;
      if (now === undefined || stopped || loadError || !aiJobs.record) return; // undefined: it ended already
      const overseerAgentId = overseer ? (await overseer.state().catch(() => null))?.agentId ?? null : null;
      if (!turnCause(await store.snapshot(), event.agent.id, { overseerAgentId, startedAt: now, now })) return;
      const snap = await (paseo as unknown as { agents: { ref(id: string): { refresh(): Promise<{ agent?: { lastUsage?: Record<string, number> | null } } | null> } } }).agents.ref(event.agent.id).refresh().catch(() => null);
      const total = runningCost(snap?.agent?.lastUsage);
      if (total !== null && turnStarts.get(event.agent.id) === now) turnCostAtStart.set(event.agent.id, total);
    }),
    server.on("agent.turn_ended", async (event, { paseo }) => {
      const startedAt = turnStarts.get(event.agent.id) ?? null; turnStarts.delete(event.agent.id);
      const costBefore = turnCostAtStart.get(event.agent.id) ?? null; turnCostAtStart.delete(event.agent.id);
      await ready;
      if (stopped || loadError || !aiJobs.record) return;
      const overseerAgentId = overseer ? (await overseer.state().catch(() => null))?.agentId ?? null : null;
      const cause = turnCause(await store.snapshot(), event.agent.id, { overseerAgentId, startedAt, now: Date.now() });
      if (!cause) return;
      const snap = await (paseo as unknown as { agents: { ref(id: string): { refresh(): Promise<{ agent?: { model?: string | null; lastUsage?: Record<string, number> | null } } | null> } } }).agents.ref(event.agent.id).refresh().catch(() => null);
      await aiJobs.record.append(turnRow(cause, { provider: event.agent.provider, model: snap?.agent?.model ?? null, lastUsage: snap?.agent?.lastUsage ?? null }, event.outcome, Date.now(), costBefore)).catch(() => undefined);
    }),
    server.on("agent.permission_requested", async event => gateway.directory.permissionRequested(event.agent.id, event.request as { id?: string })),
    server.on("agent.permission_resolved", async event => gateway.directory.permissionResolved(event.agent.id, event.requestId)),
    server.on("agent.archived", async event => gateway.directory.agentArchived(event.agent.id, event.archivedAt)),
    server.on("agent.closed", async event => gateway.directory.agentClosed(event.agent.id)),
    // a-turn-answers-only-what-it-had: an agent that is gone can't answer. Paseo closes a deleted one and says no more,
    // so while it owes an answer the list is read again.
    server.on("agent.archived", async event => { await ready; if (!stopped && !loadError) await contextRequests.gone(event.agent.id, ASKED_ARCHIVED).catch(() => undefined); }),
    server.on("agent.closed", async event => { await ready; if (!stopped && !loadError && (await contextRequests.owing()).has(event.agent.id)) gateway.directory.markDirty(); }),
    () => promptOffers.stop(),
    server.on("agent.closed", async event => promptOffers.forget(event.agent.id)),
    server.on("agent.archived", async event => { promptOffers.forget(event.agent.id, true); turnsSeen.forget(event.agent.id); endedTurnStart.delete(event.agent.id); }),
    // 0.16: the background flag first shows up here (it isn't in session_open yet), so the hook learns it now.
    server.on("agent.created", async (event, { paseo }) => { const background = ready.then(() => isBackground(event.agent.id, paseo)); taskLinks.created({ id: event.agent.id, parentAgentId: event.agent.parentAgentId, workspaceId: event.agent.workspaceId, title: event.agent.title, background }); await background; await gateway.directory.agentCreated(event.agent); }),
    // a-hand-off-carries-its-task: a new agent's first turn reads its first prompt once and links the task it names.
    server.on("agent.turn_started", async (event, { paseo }) => { await ready; if (stopped || loadError) return; linkApi = paseo; await taskLinks.firstTurn(event.agent.id).catch(() => undefined); }),
    server.on("agent.turn_ended", async event => { await ready; if (!stopped && !loadError && !endsOnStoppedPrompt(event.outcome)) await prAnswers.turnEnded(event.agent.id).catch(answersFailed); }),
    server.on("agent.turn_ended", async event => { if (!stopped && !loadError) await taskLinks.firstTurn(event.agent.id).catch(() => undefined); }),
    server.on("workspace.created", async event => gateway.directory.workspaceCreated(event.workspace)),
    server.on("workspace.archived", async event => terminalOutput.forget(event.workspace.id)),
    server.on("workspace.archived", async event => gateway.directory.workspaceArchived(event.workspace.id)),
    server.on("agent.turn_started", async () => updater.activity()),
    server.on("agent.turn_ended", async () => { updater.activity(); void evaluateMove(); }),
    // a-derived-view-is-built-when-read: the Overseer's digest, built for the turn its prompt hook is about to read.
    server.on("agent.turn_started", async event => { await ready; if (stopped || loadError || !overseer) return; await overseer.turnStarted(event.agent.id).catch(() => undefined); }),
    // A newer main-agent turn supersedes the failed turn's automatic hold (shared/status.ts holdSuperseded).
    // A turn writes only the workspace it is about (server/turn-events.ts, a-send-never-clones-the-whole-state): a
    // superseded hold lifts, the owned workspace's Done ends, the main agent's archived workspace reopens (invariant
    // 111), and a dormant workspace becomes active again.
    server.on("agent.turn_started", async event => {
      await ready;
      if (stopped || loadError) return;
      const { lifted, owned, woken, reopened } = await turnStarted(store, event.agent, event.turnId ?? null);
      if (owned) gateway.markDirty(event.agent.id);
      for (const id of new Set([...lifted, ...(woken ? [woken] : []), ...(reopened ? [reopened] : [])])) void engine.nudge(id);
    }),
    server.on("agent.turn_ended", async (event, { paseo }) => { seen(); inboxHook(async () => {
      await inbox.turnEnded(event.agent, event.outcome, event.turnId);
      await fullConversations.turnEnded(event.agent.id, { turnId: event.turnId, outcome: event.outcome });
      if (event.outcome.kind !== "failed" || refusesNothing(event.outcome.error.message) || quotaStop(event.outcome.error.message, event.agent.provider)) return;
      const full = conversationFull(event.outcome.error.message, (event.outcome.error as { code?: unknown }).code);
      const compacting = full && (await inbox.compactingAgents()).some(([id]) => id === event.agent.id);
      await fullConversations.tell(event.agent.id, event.outcome.error.message, compacting ? "again" : full ? "person" : "check");
    }); }),
    server.on("agent.permission_requested", async (event, { paseo }) => { seen(); inboxHook(async () => { await inbox.permissionRequested(event.agent, event.request); await writeBriefState(); }); }),
    server.on("agent.permission_resolved", async (event, { paseo }) => { seen(); inboxHook(async () => { await inbox.permissionResolved(event.agent, event.requestId); await writeBriefState(); }); }),
    server.on("agent.closed", async event => inboxHook(() => inbox.closed(event.agent))),
    server.on("agent.archived", async event => inboxHook(() => inbox.archived([event.agent.id]))),
    // An archived Overseer comes back with a handoff summary (the next inbox tick also checks).
    server.on("agent.archived", async (event, { paseo }) => { seen(); inboxHook(async () => { if (event.agent.id === (await overseer!.state()).agentId) await overseer!.ensure(paseo as unknown as OverseerPaseo); }); }),
    server.on("workspace.archived", async (event, { paseo }) => { seen(); inboxHook(async () => { if (event.workspace.id === (await overseer!.state()).workspaceId) await overseer!.ensure(paseo as unknown as OverseerPaseo); }); }),
    server.on("workspace.archived", async event => inboxHook(() => inbox.workspaceArchived(event.workspace.id))),
    // Follow-up's own tools first, then Wait's on top (every interactive Claude session, tracked or not).
    server.before("agent.session_open", withWait(async ({ request }, { paseo }) => {
      await ready;
      if (loadError || stopped || request.purpose !== "interactive") return request;
      // A background agent gets no Follow-up treatment, except Follow-up's own recovery agent: exempt by Follow-up's
      // record (a recovery batch names it as recipient), never by labels, which any plugin can write. Without this, a
      // background recovery agent loses its tools on its second session (resume, reload, plugin update).
      if (await opensBackground(request, paseo) && !recordedRecoveryAgent(await store.snapshot(), request.agentId)) return request;
      // The Overseer: needs_you (no Stop-hook nudge), the action tools and its routing tools. Never tracked.
      if (request.labels[OVERSEER_LABEL] === "1") {
        const env = { ...request.env, FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: request.provider };
        return withTools({ ...request, env }, false, request.provider, true, true);
      }
      const saved = await store.snapshot();
      let w = saved.workspaces.find(w => w.enable_tracking && !w.archived && (w.mainAgentId === request.agentId || w.batches.some(b => b.recipientAgentId === request.agentId && !b.settledAt && b.tasks.every(t => t.kind === "inventory") && ["sending", "sent", "uncertain", "blocked"].includes(b.state))));
      if (!w && request.workspaceId && !saved.workspaces.some(w => w.id === request.workspaceId && (w.archived || w.mainAgentId !== request.agentId))) {
        // an-agent-s-first-session-gets-its-tools: Paseo doesn't list this agent until its first session is open, so
        // discovery counts it from the request. A first session then gets what any later one would.
        const opening = { id: request.agentId, workspaceId: request.workspaceId, provider: request.provider, cwd: request.cwd, title: request.title, labels: request.labels };
        await followOpened(opening).catch(() => missedOpens.add(opening.workspaceId, () => followOpened(opening, saved)));
        w = (await store.snapshot()).workspaces.find(w => w.enable_tracking && w.mainAgentId === request.agentId);
      }
      const root = !!request.workspaceId && !isRecovery(request.labels) && await isWorkspaceRoot({ id: request.agentId, workspaceId: request.workspaceId, labels: request.labels }, async id => (await paseo.agents.ref(id).refresh())?.agent);
      // F2: needs_you and the Stop-hook nudge reach every root agent while the inbox is on, tracked or not.
      const brief = (await inboxSettings()).enable_inbox ? request.provider : null;
      if (!w && root) {
        w = await store.mutate(state => {
          const workspace = state.workspaces.find(w => w.id === request.workspaceId && w.enable_tracking && !w.archived);
          if (workspace) { workspace.contributorAgentIds = [...new Set([...(workspace.contributorAgentIds ?? []), request.agentId])]; gateway.directory.contributorJoined(request.agentId, workspace.id); }
          return workspace;
        });
      }
      if (!w) {
        // Root agents get the action tools (agent parity) and, while the inbox is on, needs_you.
        // a-hand-off-carries-its-task: a non-root agent that is, or may become, linked to a task gets that role's tools.
        if (!root) return !isRecovery(request.labels) && !request.background && linkPossible(saved, request.agentId, request.workspaceId, request.labels["paseo.parent-agent-id"] ?? null, await cachedChain(request.agentId, scopes(saved), request)) && await gate("task-links:tools") ? withTools(request, false, null, false, false, true) : request;
        return withTools({ ...request, env: { ...request.env, ...(brief ? { FOLLOW_UP_BRIEF: brief } : {}) } }, false, brief, true);
      }
      const recovery = w.mainAgentId !== request.agentId && !w.contributorAgentIds?.includes(request.agentId);
      const main = !recovery && w.mainAgentId === request.agentId ? brief : null;
      // Invariant 921: a root contributor may be made main mid-session; its session gets needs_you now (openFlags).
      return withTools({ ...request, env: { ...request.env, FOLLOW_UP_CLI: bridge, FOLLOW_UP_CLIENT_ENTRY: clientEntry(), ...(recovery ? { FOLLOW_UP_RECOVERY: "1" } : {}), ...(main ? { FOLLOW_UP_BRIEF: main } : {}) } }, recovery, main, root && !recovery, false, false, root && !recovery && !!brief);
    })),
    server.on("agent.turn_ended", async (event, { paseo, signal }) => {
      // When it started: null while its start wasn't told, 0 for one a newer turn already took the place of.
      const endedAt = Date.now();
      const open = turnsSeen.open(event.agent.id), replaced = turnsSeen.ended(event.agent.id, event.turnId ?? null);
      const startedAt = replaced ? 0 : open ? turnStartedAt.get(event.agent.id) ?? null : null;
      if (startedAt) endedTurnStart.set(event.agent.id, startedAt);
      repairTurns.delete(event.agent.id);
      const settled = stoppedPrompts.turnEnded(event.agent.id, event.outcome, event.turnId ?? null);
      // At once, before the next turn's start is handled.
      if (event.outcome.kind === "canceled") taskUpdates.turnCanceled(event.agent.id, endedAt, replaced);
      await ready;
      if (stopped || loadError) return;
      await settled.catch(error => console.warn(`[follow-up] couldn't look up a stopped message: ${error instanceof Error ? error.message : String(error)}`));
      if (event.outcome.kind !== "canceled") taskUpdates.turnEnded(event.agent.id, endedAt);
      // This turn goes on, so nothing failed: no hold, no stopped recovery, and an ask still waits for its answer.
      if (endsOnStoppedPrompt(event.outcome)) { gateway.markDirty(event.agent.id); return; }
      if (owedKept && event.agent.id === (await overseer?.state().catch(() => null))?.agentId)
        void (async kept => kept.turnEnded({ agent: event.agent.id, startedAt, endedAt, kind: event.outcome.kind, why: event.outcome.kind === "failed" ? event.outcome.error.message : null, provider: event.agent.provider ?? null,
          forSend: event.outcome.kind === "canceled" && ourSendCanceled(queue.lastSendTo(event.agent.id), endedAt, startedAt),
          turnId: event.turnId ?? null,
          // Last, so everything above is as it was when the turn ended. The read is the one the handlers below share; one that failed or is empty says nothing.
          compacted: event.outcome.kind === "completed" && await inboxDirectory.turnItems!(event.agent.id, event.turnId ?? null).then(items => items.length ? compactionOnly(items) : null, () => null) }))(owedKept);
      const turnRead = () => inboxDirectory.turnItems!(event.agent.id, event.turnId ?? null);
      const thisEnd = { turnId: event.turnId ?? null, finished: event.outcome.kind === "completed", at: endedAt, startedAt: startedAt || null };
      if (event.outcome.kind === "failed" && conversationGone(event.outcome.error)) await contextRequests.gone(event.agent.id, GONE_REASON).catch(() => undefined);
      void answersKept?.turnEnded(event.agent.id, event.outcome.kind === "completed" ? "finished" : event.outcome.kind === "failed" ? "failed" : "stopped", endedAt).catch(() => undefined);
      const interruption = event.outcome.kind === "canceled" || event.outcome.kind === "failed" ? { turnId: event.turnId, at: new Date().toISOString(), kind: event.outcome.kind } : null;
      const assigned = (await store.snapshot()).workspaces.find(w => w.enable_tracking && w.batches.some(b => b.recipientAgentId === event.agent.id && b.tasks.every(t => t.kind === "inventory") && ["sending", "sent", "uncertain"].includes(b.state)));
      if (assigned) {
        const guarded = interruption && await sessionGuardOwnsInterruption(event.agent.id, interruption).catch(() => false);
        if (["canceled", "failed"].includes(event.outcome.kind) && !guarded) await store.mutateWorkspace(assigned.id, w => { const b = w.batches.find(b => b.recipientAgentId === event.agent.id && ["sending", "sent", "uncertain"].includes(b.state)); if (b) { b.state = "blocked"; b.result = b.acknowledgmentError ? `Recovery acknowledgment was refused: ${b.acknowledgmentError.error}` : "Recovery stopped or failed. Check its agent before retrying."; } });
        void engine.nudge(assigned.id); await contextRequests.turnEnded(event.agent.id, turnRead, thisEnd).catch(() => undefined); return;
      }
      // a-repair-goes-to-the-prs-agent: what a task's agent opened, from this turn's one read, which TurnTimeline.whole
      // passes on (a helper is in no workspace of ours). A repair that waits for this turn to end goes now.
      const now = await store.snapshot();
      if (onHandedTask(now, event.agent.id)) await turnRead().catch(() => undefined);
      for (const w of now.workspaces) if (w.ownerRepairs?.some(r => r.agentId === event.agent.id && r.state === "queued")) void engine.nudge(w.id);
      if (!agentTrackedWorkspace(await store.snapshot(), event.agent.id)) { await contextRequests.turnEnded(event.agent.id, turnRead, thisEnd).catch(() => undefined); return; }
      // Since Paseo 0.13 the lifecycle payload deliberately contains no history.
      // Read the ended turn through the plugin-owned API, outside the state lock: one read from the agent's cursor,
      // shared with the inbox's handler and with discovery, which the read is kept for (a-turn-s-timeline-is-read-once).
      const items = await inboxDirectory.turnItems!(event.agent.id, event.turnId ?? null).catch(() => null);
      gateway.markDirty(event.agent.id);
      if (signal.aborted || stopped) return;
      const guarded = !!interruption && await sessionGuardOwnsInterruption(event.agent.id, interruption).catch(() => false);
      // Only the developer's Stop holds (shared/status.ts cancelCause): a turn already replaced by a newer one (the
      // developer's or another agent's message), a /compact, or a closed or reloaded session never does.
      // Asked when the hold is written: the turn that took this one's place can start during the reads here.
      const newerTurn = () => { const started = startedTurns.get(event.agent.id); return !!started && started !== event.turnId; };
      // Smart Session's own record of a /compact it just delivered: the canceled turn was that compaction.
      const compaction = event.outcome.kind === "canceled" && await compactionJustDelivered(event.agent.id, Date.parse(interruption!.at)).catch(() => false);
      // Invariant 247: a cancel right after Follow-up's own send to this agent is that send's, never the developer's Stop, unless the send began this turn.
      const ourSend = event.outcome.kind === "canceled" && ourSendCanceled(queue.lastSendTo(event.agent.id), Date.parse(interruption!.at), startedAt);
      const nudged = await turnEnded(store, event.agent.id, event.outcome, event.turnId ?? null, items, { interruption, guarded, newerTurn, compaction, ourSend, sources: senderSources });
      if (nudged) void engine.nudge(nudged);
      // a-working-agent-is-in-use: a turn the main agent started on its own (another agent, its schedule, a message it
      // asked for) counts as use; Follow-up's repair, recovery and bookkeeping turns never do.
      if (ownTurn(items)) await noteInUse(event.agent.id).catch(() => undefined);
      // An outside run's ask the agent was answered on: re-read its run, and an answer it still shows open comes back once.
      await engine.outsideTurnEnded(event.agent.id, !!items && compactionOnly(items)).catch(() => undefined);
      // A provider without the hook: the Stop hook's checks, from this same read (an-agent-on-any-provider-gets-follow-up).
      await turnEnd.turnEnded(event.agent, event.outcome, event.turnId ?? null, items).catch(() => undefined);
      // Your questions' turn-end capture, from this same read (any provider): an ask this turn answered without
      // context_reply takes the agent's last message after it as its answer; a turn that didn't have it, or can't be read, leaves it open.
      await contextRequests.turnEnded(event.agent.id, items, thisEnd).catch(() => undefined);
    }),
    server.on("workspace.archived", async event => { await ready; if (!loadError && !stopped) void tidySecrets(event.workspace.id); if (!loadError && !stopped) await store.mutate(state => { const w = state.workspaces.find(w => w.id === event.workspace.id); if (w) w.archived = true; }); if (!loadError && !stopped) await tidyStepCards().catch(() => undefined); }),
  ];
  // a-new-worker-starts-once-the-old-one-exits, the old side: when Paseo's process goes away without stopping this one
  // (2026-11-16: the daemon worker exited at its own 10 s force-exit, before it stopped any plugin, and its tree kill
  // missed the orphaned plugin processes), the IPC channel closes. Stop within the deadline and exit, so the lock frees
  // and the next worker starts. A normal stop removes the listener first.
  const hostGone = () => { void stop().finally(() => process.exit(0)); };
  if (process.connected) process.once("disconnect", hostGone);
  let stopping: Promise<void> | null = null;
  const stop = () => stopping ??= (async () => {
    process.off("disconnect", hostGone);
    restoreConsole();
    if (secretTimer) clearInterval(secretTimer); missedOpens.stop(); toolsInstance.stop();
    gateway.directory.onAgentsChanged = () => {};
    gateway.directory.onWorkspacesRead = () => {}; workspaceStates.stop();
    clearInterval(reviewTimer); archiveReview.stop();
    stopped = true; prAnswers.stop(); void guardSocket.stop(); waitedCards.stop(); stepPermissions.stop(); cardActs?.stop(); stepCards?.stop(); void terminalRuns.stop(); terminalOutput.stop(); terminalScreens.stop(); void prReviewsMade?.then(r => r.held.stop(), () => undefined); signInMade?.stop(); wait.close(); updater.stop(); pluginMove.stop(); governor.stop(); if (timer) clearTimeout(timer); if (aboutTimer) clearTimeout(aboutTimer); if (linkedTimer) clearTimeout(linkedTimer); if (titleTimer) clearTimeout(titleTimer); if (reportTimer) clearTimeout(reportTimer); aiJobs.stop(); inboundKept?.stop(); relayKept?.stop(); answersKept?.stop(); bundleKept?.stop(); owedKept?.stop(); void telegram.stop(); void slackKept?.stop(); slackHandoverKept?.stop(); slackInboundKept?.stop(); slackRelayKept?.stop(); slackVoicePool?.close(); voicePoolKept?.close(); dispatcher.stop(); heldPlans.stop(); ranker = null; if (inboxTimer) clearTimeout(inboxTimer); inbox.stop(); fullConversations.stop(); queue.stop(); rpcTiming.stop(); if (hookTimer) clearInterval(hookTimer); clearInterval(ghCommandsTimer); if (dueTimer) clearInterval(dueTimer); if (prsWarmTimer) clearTimeout(prsWarmTimer); memoryWatch?.stop(); displayOff?.(); usageWatch?.close(); removers.forEach(remove => remove());
    // One deadline for every wait (worker-stop-never-waits-on-a-stuck-pass, server/teardown.ts): start-up and the work
    // in flight may be stuck on a daemon or CLI that never answers. Work that ends inside the deadline is saved; what
    // outlives it can't write, because the store closes before the lock is released. Nothing is awaited before
    // stopWorker: a wait here has a deadline of its own on top (2026-12-22: 1.5 s for the secrets guard, past Paseo's 2 s).
    engineLink.close();
    await stopWorker({ prs: prInboxKept ?? undefined, files: [contextRequests, checkWatches, reviewerStore, agentSettings, prWorkflow, labelQueues, queue, prStats, alerts, deviceZone, hostsSeen, prInboxFile, githubUsage(), jobRuns(), prOpeners], ready, guard: () => secretsStarted.then(() => secretGuard.stop()), hooks: hooksStarted ? () => agentHooks.stop() : undefined, actions, closeConnections, engine, store, inbox: inbox.store, unlock: async () => store.releaseLock() });
  })();
  return stop;
}
