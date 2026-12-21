// Crisp monochrome Expressive Code / Shiki themes matching Eyepatch's light
// warm-paper palette and neutral dark palette. No rainbow syntax colors.

export const eyepatchLightTheme = {
  name: "eyepatch-light",
  type: "light",
  colors: {
    "editor.background": "#FFFFFF",
    "editor.foreground": "#141416",
    "editorLineNumber.foreground": "#9A9893",
    "editor.selectionBackground": "#E9E6DF",
    "editor.lineHighlightBackground": "#F6F4EF",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#787774", fontStyle: "italic" },
    },
    {
      scope: [
        "keyword",
        "storage.type",
        "storage.modifier",
        "keyword.control",
        "keyword.operator.expression",
        "support.type.property-name.css",
        "entity.name.tag",
      ],
      settings: { foreground: "#141416", fontStyle: "bold" },
    },
    {
      scope: ["string", "string.quoted", "constant.other.color", "string.regexp"],
      settings: { foreground: "#4A4946" },
    },
    {
      scope: ["constant.numeric", "constant.language", "variable.other.constant", "support.constant"],
      settings: { foreground: "#2C2B29", fontStyle: "bold" },
    },
    {
      scope: [
        "entity.name.function",
        "support.function",
        "entity.other.attribute-name",
        "entity.other.attribute-name.class.css",
        "entity.other.attribute-name.id.css",
      ],
      settings: { foreground: "#141416" },
    },
    {
      scope: ["punctuation", "meta.brace", "keyword.operator"],
      settings: { foreground: "#62615F" },
    },
    {
      scope: ["variable", "meta.definition.variable"],
      settings: { foreground: "#262523" },
    },
  ],
};

export const eyepatchDarkTheme = {
  name: "eyepatch-dark",
  type: "dark",
  colors: {
    "editor.background": "#1D1D1D",
    "editor.foreground": "#EDEDED",
    "editorLineNumber.foreground": "#636363",
    "editor.selectionBackground": "#313131",
    "editor.lineHighlightBackground": "#242424",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#7D7D7D", fontStyle: "italic" },
    },
    {
      scope: [
        "keyword",
        "storage.type",
        "storage.modifier",
        "keyword.control",
        "keyword.operator.expression",
        "support.type.property-name.css",
        "entity.name.tag",
      ],
      settings: { foreground: "#FFFFFF", fontStyle: "bold" },
    },
    {
      scope: ["string", "string.quoted", "constant.other.color", "string.regexp"],
      settings: { foreground: "#BDBDBD" },
    },
    {
      scope: ["constant.numeric", "constant.language", "variable.other.constant", "support.constant"],
      settings: { foreground: "#DEDEDE", fontStyle: "bold" },
    },
    {
      scope: [
        "entity.name.function",
        "support.function",
        "entity.other.attribute-name",
        "entity.other.attribute-name.class.css",
        "entity.other.attribute-name.id.css",
      ],
      settings: { foreground: "#EDEDED" },
    },
    {
      scope: ["punctuation", "meta.brace", "keyword.operator"],
      settings: { foreground: "#9A9A9A" },
    },
    {
      scope: ["variable", "meta.definition.variable"],
      settings: { foreground: "#D8D8D8" },
    },
  ],
};
