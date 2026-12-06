const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");

module.exports = function (api) {
  api.cache(true);
  return {
    // GT's plugins run before the preset's compiler. The first hashes each message at build time,
    // which Hermes is slow to do on a phone. The second turns tagged templates into calls: React
    // Compiler skips a component that holds a tagged template with a value in it.
    plugins: [
      precomputeMessages,
      lowerTaggedTemplates,
      // TESSAYA_BRAND=1 brands a development bundle too, so a dev client on Metro reads as the Tessaya app.
      ...(process.env.APP_VARIANT === "tessaya" || process.env.TESSAYA_BRAND === "1"
        ? ["./plugins/tessayaBrandBabel.cjs"]
        : []),
    ],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
