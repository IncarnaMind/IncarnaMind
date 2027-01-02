const { app } = require("electron");

const language = process.env.INCARNAMIND_TEST_SYSTEM_LANGUAGE;
if (language) {
  app.getPreferredSystemLanguages = () => [language];
}
