import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type HomeSettings, isHomeLaunchedThreadId } from "@t3tools/contracts/home";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Project as ProjectRecord } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as FleetService from "../../../home/FleetService.ts";
import * as HomeService from "../../../home/HomeService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as LaunchNotices from "../../LaunchNotices.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";

it.effect("makes Home name a project and watches the thread before launching it", () =>
  Effect.gen(function* () {
    const homeThreadId = ThreadId.make("home:current");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const caller = {
      id: homeThreadId,
      projectId: ProjectId.make("project:home"),
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      activeRunId: "active-run",
      archivedAt: null,
      deletedAt: null,
    } as OrchestrationV2ThreadShell;
    const steps: Array<string> = [];
    let home = { threadId: homeThreadId, watchAll: false, watches: [] } as HomeSettings;
    const dependencies = Layer.mergeAll(
      ServerSettings.layerTest(),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      Layer.mock(PeerForwarding.PeerForwarding)({}),
      Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
      Layer.mock(LaunchNotices.LaunchNotices)({}),
      Layer.mock(HomeService.HomeService)({
        available: true,
        isHome: () => Effect.succeed(true),
        updateWatches: (_homeThreadId, update) => {
          home = update(home);
          steps.push(`watch ${home.watches.map((watch) => watch.threadId).join()}`);
          return Effect.succeed(home);
        },
      }),
      Layer.mock(FleetService.FleetService)({}),
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "session",
        thread: { threadId: homeThreadId, providerSessionId: "session", providerInstanceId },
        client: undefined,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(caller),
      }),
      // Home launches in its own environment; the watch must already be saved.
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (launch) => {
          steps.push(`launch ${launch.threadId}`);
          return Effect.succeed({
            threadId: launch.threadId,
            projection: {
              thread: {
                id: launch.threadId,
                projectId: launch.projectId,
                title: launch.title,
                modelSelection: launch.modelSelection,
              },
              runs: [],
            },
            resumed: false,
          } as unknown as ThreadLaunch.ThreadLaunchResult);
        },
      }),
      Layer.mock(Project.ProjectService)({
        getById: (projectId) =>
          Effect.succeedSome({
            id: projectId,
            workspaceRoot: projectId === caller.projectId ? "/data/home" : "/code/app",
          } as unknown as ProjectRecord),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isInHomeFolder: (candidate) => Effect.succeed(candidate.startsWith("/data/home")),
      }),
      DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
    ).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-home-launch-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const handle = (params: Parameters<typeof toolkit.handle<"t3_thread_launch">>[1]) =>
      toolkit
        .handle("t3_thread_launch", params)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    const unnamed = yield* handle({ title: "Audit", message: "Review the change" });
    expect(unnamed.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    const own = yield* handle({ title: "Audit", projectId: caller.projectId });
    expect(own.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    expect(steps).toEqual([]);

    // The watch is saved before the launch, under the id the launch then uses.
    const result = yield* handle({ title: "Audit", projectId: ProjectId.make("project:app") });
    const { threadId } = result.at(-1)!.result as { threadId: string };
    expect(isHomeLaunchedThreadId(threadId)).toBe(true);
    expect(steps).toEqual([`watch ${threadId}`, `launch ${threadId}`]);

    // Home archives and settles; it never deletes.
    const deleted = yield* toolkit
      .handle("t3_project_delete", { projectId: ProjectId.make("project:app"), force: true })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(deleted.at(-1)?.result).toMatchObject({ code: "capability_denied" });
  }),
);
