import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { useOpenThreadAt } from "../useDismissThenOpenThread";
import { useWaitingRowsBySnooze, WaitingThreadsList } from "./WaitingThreadsSheet";

/**
 * The waiting threads as a page. A thread slides in on top of it, and Back or an answer leads to
 * the same place in the list again. Once nothing waits any more after one, the page leaves too.
 */
export function WaitingThreadsScreen() {
  const navigation = useNavigation();
  const openThreadAt = useOpenThreadAt();
  const focused = useIsFocused();
  const { awake } = useWaitingRowsBySnooze();
  const [opened, setOpened] = useState(false);
  const finished = opened && focused && !awake.some((row) => row.attention.total > 0);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the server empties the list, and the page then has nothing left to show
  useEffect(() => {
    if (finished) navigation.goBack();
  }, [finished, navigation]);
  return (
    <View className="flex-1 bg-screen">
      <AppBar title="Waiting on you" onBack={() => navigation.goBack()} />
      <WaitingThreadsList
        onOpenThread={(thread, ask) => {
          setOpened(true);
          openThreadAt(thread, ask);
        }}
      />
    </View>
  );
}
