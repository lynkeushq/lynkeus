---
id: any-of-targets
title: anyOf takes a testID with a text, part of a text and nth, as a single wait does
---
steps:
  - app.wait: { anyOf: [{ testId: title, text: "Hello, nobody" }, { testId: title, text: "Hello, agent" }] }
  - app.wait: { anyOf: [{ testId: details, text: "Details" }, { text: "agent", contains: true }] }
  - app.wait: { anyOf: [{ testId: next-button, text: "Next", nth: 0 }, "#nowhere"] }
  - app.press: "#next-button"
  - app.wait: { anyOf: [{ testId: title, text: "Hello, agent" }, { testId: details, text: "Details" }] }
  - app.see: "#details"
