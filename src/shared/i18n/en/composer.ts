export const messages = {
  "composer.chip.area": "Figure · {location}",
  "composer.chip.figure": "Figure",
  "composer.chip.rowsOnly": "rows {range}",
  "composer.chip.rowsWithSheet": "{sheet} · rows {range}",
  "composer.chip.slide": "{document} · slide {range}",
  "composer.model.localModeOff": "Unavailable: “Keep everything on this computer” is on",

  "composer.scope.all": "All Documents",
  "composer.scope.change": "{name}. Change the Search scope (@)",
  "composer.scope.leftOut": "All Documents · {count} Folders left out",
  "composer.scope.leftOut.one": "All Documents · 1 Folder left out",
  "composer.scope.leftOut.short": "All Documents · {count} left out",
} as const satisfies Record<string, string>;
