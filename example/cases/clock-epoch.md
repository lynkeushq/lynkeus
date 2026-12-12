---
id: clock-epoch
title: A case starts its clock at an instant of its own
launch: { epoch: "2026-03-01T09:00:00Z" }
---
steps:
  - app.press: "#probe-button"
  - app.see: { testId: started-at, text: "2026-03-01T09:0", contains: true }
