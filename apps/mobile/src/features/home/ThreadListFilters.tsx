import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ListFilterChip, ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import type {
  HomeListFilterMenuEnvironment,
  HomeListFilterMenuProject,
} from "./home-list-filter-menu";

interface ThreadListFilterProps {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly selectionActive?: boolean;
  readonly onToggleSelectionMode?: () => void;
}

export type ProjectChipIndicator = "attention" | "working";

type ProjectChipProps = Pick<
  ThreadListFilterProps,
  "projects" | "selectedProjectKey" | "onProjectChange"
> & {
  readonly indicatorByProjectKey?: ReadonlyMap<string, ProjectChipIndicator>;
  /** Pinned to the right of the scrolling chips, such as the Edit button. */
  readonly trailing?: ReactNode;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter?: number;
};

function ProjectChips(props: ProjectChipProps) {
  const gt = useGT();
  return (
    <>
      <ListFilterChip
        label={gt({ context: "project filter chip" })`All`}
        accessibilityLabel={gt`Show threads from every project`}
        active={props.selectedProjectKey === null}
        onPress={() => props.onProjectChange(null)}
      />
      {props.projects.map((project) => (
        <ListFilterChip
          key={project.key}
          label={project.label}
          active={project.key === props.selectedProjectKey}
          indicator={props.indicatorByProjectKey?.get(project.key) ?? null}
          onPress={() =>
            props.onProjectChange(project.key === props.selectedProjectKey ? null : project.key)
          }
        />
      ))}
    </>
  );
}

const ROW_STYLE = { paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 } as const;

function ChipRow(props: {
  readonly trailing?: ReactNode;
  readonly gutter?: number | undefined;
  readonly children: ReactNode;
}) {
  return (
    <View className="flex-row items-start" style={{ marginHorizontal: -(props.gutter ?? 0) }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="flex-1"
        style={{ overflow: "visible" }}
        contentContainerStyle={ROW_STYLE}
      >
        {props.children}
      </ScrollView>
      {props.trailing ? <View className="bg-screen pl-2 pr-4 pt-0.5">{props.trailing}</View> : null}
    </View>
  );
}

/** Project chips alone, for lists whose environment filter lives elsewhere. */
export function ProjectFilterChips(props: ProjectChipProps) {
  if (props.projects.length < 2 && !props.trailing) return null;
  return (
    <ChipRow trailing={props.trailing} gutter={props.gutter}>
      {props.projects.length > 1 ? <ProjectChips {...props} /> : null}
    </ChipRow>
  );
}

export function ThreadListFilters(
  props: ThreadListFilterProps &
    Pick<ProjectChipProps, "indicatorByProjectKey" | "trailing" | "gutter">,
) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const selectedEnvironment = props.environments.find(
    (environment) => environment.environmentId === props.selectedEnvironmentId,
  );
  return (
    <ChipRow trailing={props.trailing} gutter={props.gutter}>
      <ListFilterMenu
        label={selectedEnvironment?.label ?? gt`All environments`}
        selectionIcon={selectedEnvironment?.icon}
        accessibilityLabel={gt`Filter threads by environment`}
        active={selectedEnvironment !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All environments`,
            state: props.selectedEnvironmentId === null ? "on" : "off",
          },
          ...props.environments.map((environment) => ({
            id: JSON.stringify(environment.environmentId),
            title: environment.label,
            image: environment.icon,
            state:
              environment.environmentId === props.selectedEnvironmentId
                ? ("on" as const)
                : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onEnvironmentChange(null);
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onEnvironmentChange(environment.environmentId);
          }
        }}
      />
      {props.projects.length > 1 ? <ProjectChips {...props} /> : null}
      {props.selectedEnvironmentId !== null || props.selectedProjectKey !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Reset thread filters`}
          className="h-8 w-8 items-center justify-center"
          onPress={() => {
            props.onEnvironmentChange(null);
            props.onProjectChange(null);
          }}
        >
          <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {props.onToggleSelectionMode ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
          accessibilityLabel={props.selectionActive ? gt`Cancel selection` : gt`Select threads`}
          icon="checkmark.circle"
          selected={props.selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={props.onToggleSelectionMode}
        />
      ) : null}
    </ChipRow>
  );
}
