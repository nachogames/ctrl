import * as Layer from "effect/Layer";

import * as FleetService from "./FleetService.ts";
import * as HomeForwardedLaunches from "./HomeForwardedLaunches.ts";
import * as HomeService from "./HomeService.ts";

/** Home's services, shared by the WebSocket and MCP transports. */
export const HomeLayer = Layer.mergeAll(
  FleetService.layer,
  // Watches the threads Shift launches on linked machines.
  HomeForwardedLaunches.layer,
).pipe(Layer.provideMerge(HomeService.layer));
