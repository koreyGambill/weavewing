export const ACCENT_COLORS = [
  { name: "Blue", dark: "#70dcff", light: "#087da3" },
  { name: "Orange", dark: "#fdba74", light: "#b75c17" },
  { name: "Mint", dark: "#70f0bf", light: "#087c59" },
  { name: "Pink", dark: "#ff94d7", light: "#b1267d" },
  { name: "Violet", dark: "#c6a5ff", light: "#7442bd" },
  { name: "Yellow", dark: "#f5df79", light: "#8a7010" },
  { name: "Red", dark: "#ff5a52", light: "#e9170c" },
  { name: "Teal", dark: "#12e2d5", light: "#0b847c" },
  { name: "Coral", dark: "#fb8c6a", light: "#da3c0b" },
  { name: "Cobalt", dark: "#477eff", light: "#346df4" },
  { name: "Mauve", dark: "#c99cb3", light: "#a85d82" },
  { name: "Lime", dark: "#a8ee2f", light: "#547f0a" },
  { name: "Amber", dark: "#ffa100", light: "#a06808" },
  { name: "Indigo", dark: "#6f52ff", light: "#5c3df5" },
  { name: "Green", dark: "#44e459", light: "#138622" },
  { name: "Magenta", dark: "#f15af6", light: "#ce0bd5" },
  { name: "Emerald", dark: "#11d473", light: "#0b8447" },
  { name: "Rose", dark: "#fb6089", light: "#e90c47" },
  { name: "Azure", dark: "#52a3ff", light: "#0c73e9" },
  { name: "Copper", dark: "#ca7849", light: "#ae6032" },
  { name: "Purple", dark: "#b855f1", light: "#ac39ef" },
  { name: "Sand", dark: "#d1bb94", light: "#8f713d" },
  { name: "Silver", dark: "#b7c0cd", light: "#647790" },
  { name: "Olive", dark: "#cdd22d", light: "#777a1a" },
];

export function hashAccentKey(key: string) {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}
