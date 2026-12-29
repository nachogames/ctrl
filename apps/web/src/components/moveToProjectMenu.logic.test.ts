import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { buildMoveToProjectMenuItems, parseMoveToProjectTarget } from "./moveToProjectMenu.logic";

const current = ProjectId.make("current");
const projects = [
  { id: ProjectId.make("web"), title: "Web" },
  { id: current, title: "Current" },
  { id: ProjectId.make("api"), title: "API" },
];

describe("buildMoveToProjectMenuItems", () => {
  it("lists the other projects by title", () => {
    const [item] = buildMoveToProjectMenuItems({
      projects,
      currentProjectId: current,
      running: false,
    });
    expect(item?.disabled).toBe(false);
    expect(item?.children?.map((child) => [child.id, child.label])).toEqual([
      ["move-to-project:api", "API"],
      ["move-to-project:web", "Web"],
    ]);
  });

  it("is disabled while a chat runs and absent with nowhere to go", () => {
    expect(
      buildMoveToProjectMenuItems({ projects, currentProjectId: current, running: true })[0]
        ?.disabled,
    ).toBe(true);
    expect(
      buildMoveToProjectMenuItems({
        projects: [{ id: current, title: "Current" }],
        currentProjectId: current,
        running: false,
      }),
    ).toEqual([]);
  });

  it("parses only a target id", () => {
    expect(parseMoveToProjectTarget("move-to-project:api")).toBe("api");
    expect(parseMoveToProjectTarget("move-to-project")).toBeNull();
    expect(parseMoveToProjectTarget("move-to-group:api")).toBeNull();
  });
});
