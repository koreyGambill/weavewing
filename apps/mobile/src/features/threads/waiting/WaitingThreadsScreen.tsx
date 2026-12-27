import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { useOpenThreadAt } from "../useDismissThenOpenThread";
import { useWaitingRowsBySnooze, WaitingThreadsList } from "./WaitingThreadsSheet";

/**
 * The waiting threads as a page. A thread slides in on top of it, and Back or an answer leads to
 * the same place in the list again. Once the last of what waited is answered, the page leaves too.
 */
export function WaitingThreadsScreen() {
  const navigation = useNavigation();
  const openThreadAt = useOpenThreadAt();
  const focused = useIsFocused();
  const { awake } = useWaitingRowsBySnooze();
  const waits = awake.some((row) => row.attention.total > 0);
  // Whether something waited when the user left for a thread; else its end is no reason to leave.
  const [answering, setAnswering] = useState(false);
  const finished = answering && focused && !waits;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the server empties the list, and the page then has nothing left to show
  useEffect(() => {
    if (finished) navigation.goBack();
  }, [finished, navigation]);
  return (
    <View className="flex-1 bg-screen">
      <AppBar title="Waiting on you" onBack={() => navigation.goBack()} />
      <WaitingThreadsList
        onOpenThread={(thread, ask) => {
          // A second quick tap would lay another thread over the first.
          if (!navigation.isFocused()) return;
          setAnswering(waits);
          openThreadAt(thread, ask);
        }}
      />
    </View>
  );
}
