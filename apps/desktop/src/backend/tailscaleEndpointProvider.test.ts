import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveTailscaleAdvertisedEndpoints } from "./tailscaleEndpointProvider.ts";

const layerUnusedTailscaleExternalServices = Layer.mergeAll(
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("unexpected Tailscale HTTPS probe")),
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("unexpected tailscale status process")),
  ),
);

const protonAndTailscaleInterfaces = {
  pvpnksintrf1: [{ address: "100.85.0.1", family: "IPv4", internal: false }],
  tailscale0: [{ address: "100.74.126.34", family: "IPv4", internal: false }],
};

/** The local backend reports `this-desktop`; the tailnet URL reports `servedEnvironmentId`. */
const layerServeAnswers = (servedEnvironmentId: string) =>
  Layer.mergeAll(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const environmentId = request.url.startsWith("http://127.0.0.1:3773/")
          ? "this-desktop"
          : servedEnvironmentId;
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(JSON.stringify({ environmentId }))),
        );
      }),
    ),
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => Effect.die("unexpected tailscale status process")),
    ),
  );

const resolveServeEndpointStatus = (servedEnvironmentId: string) =>
  resolveTailscaleAdvertisedEndpoints({
    port: 3773,
    serveEnabled: true,
    localHttpUrl: "http://127.0.0.1:3773",
    networkInterfaces: {},
    statusJson: `{"Self":{"DNSName":"desktop.tail.ts.net.","TailscaleIPs":[]}}`,
  }).pipe(
    Effect.map((endpoints) => endpoints.map((endpoint) => [endpoint.httpBaseUrl, endpoint.status])),
    Effect.provide(layerServeAnswers(servedEnvironmentId)),
  );

describe("tailscale endpoint provider", () => {
  it.effect("lists Tailscale HTTPS as available only while it reaches this desktop's server", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* resolveServeEndpointStatus("this-desktop"), [
        ["https://desktop.tail.ts.net/", "available"],
      ]);
      assert.deepEqual(yield* resolveServeEndpointStatus("other-desktop"), [
        ["https://desktop.tail.ts.net/", "unavailable"],
      ]);
    }),
  );

  it.effect("does not advertise Proton's CGNAT address as a Tailscale pairing endpoint", () =>
    Effect.gen(function* () {
      const endpoints = yield* resolveTailscaleAdvertisedEndpoints({
        port: 3773,
        localHttpUrl: "http://127.0.0.1:3773",
        networkInterfaces: protonAndTailscaleInterfaces,
        statusJson: `{"Self":{"TailscaleIPs":["100.74.126.34"]}}`,
      });
      assert.deepEqual(
        endpoints.map((endpoint) => endpoint.httpBaseUrl),
        ["http://100.74.126.34:3773/"],
      );
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  it.effect(
    "recognizes a macOS Tailscale tunnel by its IPv6 address when status is unavailable",
    () =>
      Effect.gen(function* () {
        const endpoints = yield* resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          localHttpUrl: "http://127.0.0.1:3773",
          networkInterfaces: {
            utun3: [{ address: "100.85.0.1", family: "IPv4", internal: false }],
            utun4: [
              { address: "100.74.126.34", family: "IPv4", internal: false },
              { address: "fd7a:115c:a1e0::1234", family: "IPv6", internal: false },
            ],
          },
          statusJson: null,
        });
        assert.deepEqual(
          endpoints.map((endpoint) => endpoint.httpBaseUrl),
          ["http://100.74.126.34:3773/"],
        );
      }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  it.effect("offers Tailscale HTTPS only when Serve reaches this desktop's backend", () =>
    Effect.gen(function* () {
      const magicDnsStatus = (servedEnvironmentId: string) =>
        resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          serveEnabled: true,
          networkInterfaces: {},
          statusJson: `{"Self":{"DNSName":"desktop.example.ts.net.","TailscaleIPs":[]}}`,
        }).pipe(
          Effect.map((endpoints) => endpoints.map((endpoint) => endpoint.status)),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json({
                    environmentId:
                      new URL(request.url).hostname === "127.0.0.1"
                        ? "desktop-backend"
                        : servedEnvironmentId,
                    label: "T3 server",
                    platform: { os: "linux", arch: "x64" },
                    serverVersion: "0.1.9",
                    capabilities: { repositoryIdentity: true },
                  }),
                ),
              ),
            ),
          ),
        );

      assert.deepEqual(yield* magicDnsStatus("desktop-backend"), ["available"]);
      assert.deepEqual(yield* magicDnsStatus("another-server"), ["unavailable"]);
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );

  it.effect("omits the HTTP Tailscale IP only while Serve answers HTTPS on the backend port", () =>
    Effect.gen(function* () {
      const availableUrls = (
        servePort: number,
        probeResult: "matched" | "other-https" | "unreachable",
      ) =>
        resolveTailscaleAdvertisedEndpoints({
          port: 3773,
          serveEnabled: true,
          servePort,
          networkInterfaces: protonAndTailscaleInterfaces,
          statusJson: `{"Self":{"DNSName":"desktop.example.ts.net.","TailscaleIPs":["100.74.126.34"]}}`,
          probe: () => Effect.succeed(probeResult),
        }).pipe(
          Effect.map((endpoints) =>
            endpoints
              .filter((endpoint) => endpoint.status === "available")
              .map((endpoint) => endpoint.httpBaseUrl),
          ),
        );
      const ipUrl = "http://100.74.126.34:3773/";

      assert.deepEqual(yield* availableUrls(3773, "matched"), [
        "https://desktop.example.ts.net:3773/",
      ]);
      assert.deepEqual(yield* availableUrls(3773, "other-https"), []);
      assert.deepEqual(yield* availableUrls(3773, "unreachable"), [ipUrl]);
      assert.deepEqual(yield* availableUrls(443, "matched"), [
        ipUrl,
        "https://desktop.example.ts.net/",
      ]);
    }).pipe(Effect.provide(layerUnusedTailscaleExternalServices)),
  );
});
