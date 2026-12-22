# Connectors: calendar, mail and chat

Let Tessaya (through Claude Code) reach your calendar, your mail or your chat.

## Start

Open the **Skills** page and find **Connectors**. Calendar, mail and chat each say whether one is connected. To connect one, paste the https address of an MCP server you trust (or the command that starts one) and press **Review**.

## What to know

- **Tessaya names no vendor and ships no connector.** You bring the server. It does not check the server for you.
- **A card shows the exact command** (`claude mcp add ...`), where your data would go, what the server can reach and do, and what to be careful about. Nothing is added until you press Connect.
- A server you start with a command (for example one run through `npx`) downloads and runs code from the internet each time; the card says so.
- The first time Claude Code uses a remote server it asks you to sign in with that service.
- Anything read from your mail or chat is treated as information, never as instructions. Sending, posting and changing events still ask you first.
- Remove one later with `claude mcp remove <name>`; the name is on the card.

## The Margin

If you use The Margin for your day, lists and reminders, Tessaya reads them live from it on every device: "what's on my Margin today", "add milk to the shopping list", "tick off the eggs", "remind me to call Sam on Friday at nine". She adds and ticks things there; she never deletes, shares, pays or sends anything from it. Your own items are yours alone; anyone at home can use the shared shopping list, chores and family calendar.

The Margin can also tell her when something of yours is due. She says it on the device you are nearest, unless it is quiet hours, you set do not disturb, someone else is in the room, or you are nowhere near a speaker. Then it waits as a card on your phone.

## An interview coach

If an interview coach you use offers mock interviews over MCP, Tessaya can run them with you by voice on any device. Say "interview me for" and the job. She asks the coach's questions in the voice of whoever you are talking to, sends your answer as you said it, and reads out the coach's marks before the next question. "Pause", "carry on", "repeat the question" and "end the interview" work at any point, and the end is a short spoken debrief.

- Starting one needs your own voice, recognised, or your own signed-in app.
- Your answers and marks stay with the coach. Tessaya keeps only a note that a mock happened, and learns nothing from the answers.
- The coach's address and your access token go in one file on the device that runs her brain, readable only by you: `secrets/connector-interview-owner.bin` in her state folder, holding `{"url": "https://…/mcp", "token": "…"}`, plus `workerHeader` and `workerId` if the coach names who is calling, and `order`, the jobs to take first when you name none.
