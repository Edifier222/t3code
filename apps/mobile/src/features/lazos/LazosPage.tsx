import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";

/** A pushed LazOS page: its bar, then either a wait message or its content in one scroll. */
export function LazosPage(props: {
  readonly title: string;
  readonly empty: { readonly title: string; readonly detail: string } | null;
  readonly children?: ReactNode;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={props.title}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {props.empty !== null ? (
        <EmptyState variant="plain" title={props.empty.title} detail={props.empty.detail} />
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-6 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
        >
          {props.children}
        </ScreenScrollView>
      )}
    </View>
  );
}

export function LazosCard(props: { readonly children: ReactNode }) {
  return <View className="gap-1.5 rounded-2xl bg-card px-4 py-3">{props.children}</View>;
}

export function LazosEmptyLine(props: { readonly text: string }) {
  return <Text className="px-4 py-3 text-sm text-foreground-muted">{props.text}</Text>;
}
