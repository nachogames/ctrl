import { useAtomValue } from "@effect/atom-react";
import { APP_ICONS } from "@t3tools/contracts/settings";
import { APP_ICON_ARTWORK } from "@t3tools/shared/appIcons";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { AppIconMark } from "../../../../components/AppIconMark";
import { AppText as Text } from "../../../../components/ui/AppText";
import { resolveAppIconPreference } from "../../../../lib/appIconPreference";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { ListChoiceRow as SettingsChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { SettingsSection } from "../../components/SettingsSection";

export function AppIconAppearanceSection() {
  const gt = useGT();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const ready = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const selected = AsyncResult.isSuccess(preferencesResult)
    ? resolveAppIconPreference(preferencesResult.value.appIcon)
    : null;

  return (
    <View className="gap-2">
      <SettingsSection title={gt`App icon`}>
        {APP_ICONS.map((design, index) => (
          <SettingsChoiceRow
            key={design}
            artwork={
              <View className="overflow-hidden rounded-xl bg-black p-1">
                <AppIconMark design={design} tone="color" size={36} />
              </View>
            }
            label={APP_ICON_ARTWORK[design].label}
            description={APP_ICON_ARTWORK[design].description}
            selected={selected === design}
            separated={index > 0}
            disabled={!ready}
            onPress={() => savePreferences({ appIcon: design })}
          />
        ))}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        {Platform.OS === "ios"
          ? gt`Changes the home screen icon too. iOS confirms each change.`
          : gt`Changes the home screen icon too. Your launcher may refresh briefly.`}
      </Text>
    </View>
  );
}
