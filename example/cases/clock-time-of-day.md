---
id: clock-time-of-day
title: A case pins its own time of day and keeps today's date
launch: { time: "12:00" }
---
steps:
  - app.press: "#probe-button"
  - app.see: { testId: started-at, text: "T12:0", contains: true }
