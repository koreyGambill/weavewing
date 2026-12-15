import type { EnvironmentAccentName } from "@weave/client-runtime/environment-accents";
import type { ImageSourcePropType } from "react-native";

export const ENVIRONMENT_ACCENT_DOT_SOURCES = {
  Red: {
    light: require("../../assets/environment-accents/red-light.png"),
    dark: require("../../assets/environment-accents/red-dark.png"),
  },
  Orange: {
    light: require("../../assets/environment-accents/orange-light.png"),
    dark: require("../../assets/environment-accents/orange-dark.png"),
  },
  Yellow: {
    light: require("../../assets/environment-accents/yellow-light.png"),
    dark: require("../../assets/environment-accents/yellow-dark.png"),
  },
  Green: {
    light: require("../../assets/environment-accents/green-light.png"),
    dark: require("../../assets/environment-accents/green-dark.png"),
  },
  Teal: {
    light: require("../../assets/environment-accents/teal-light.png"),
    dark: require("../../assets/environment-accents/teal-dark.png"),
  },
  Cobalt: {
    light: require("../../assets/environment-accents/cobalt-light.png"),
    dark: require("../../assets/environment-accents/cobalt-dark.png"),
  },
  Violet: {
    light: require("../../assets/environment-accents/violet-light.png"),
    dark: require("../../assets/environment-accents/violet-dark.png"),
  },
  Pink: {
    light: require("../../assets/environment-accents/pink-light.png"),
    dark: require("../../assets/environment-accents/pink-dark.png"),
  },
} satisfies Record<EnvironmentAccentName, Record<"light" | "dark", ImageSourcePropType>>;
