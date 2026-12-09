---
id: clock-run
title: A case without a clock of its own keeps the run's
---
steps:
  - app.press: "#probe-button"
  - app.see: { testId: started-at, text: "2026-03-01", contains: true, absent: true }
