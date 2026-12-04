# Voice

Talk to Tessaya instead of typing.

## Start

Turn on **Listen for my wake word** in Settings, Voice and wake words. Say a wake word (the ones that are on are listed there; each is a switch) and then your request, in the same breath or after a pause. The switches are one set for all your devices: a word you turn off on the desktop, or by asking ("stop answering to Freya"), is off on your phone and your Tessel too. It listens for about eight seconds for you to start, and a conversation stays open for 30 seconds after each answer, so follow-ups need no wake word.

## Personas

Each wake word is a persona with its own name and voice: say "Freya" and Freya answers in her voice, say "Alfred" and Alfred answers in his. They share one conversation, memory and set of permissions, so Freya knows what Alfred just told you. Tessaya, the lead, answers a hotkey, a typed question, or a wake word that has no persona. The default team: Tessaya leads and hands out the work; Alfred runs life, home and admin; Onyx engineers and operates (sessions, builds, releases, servers); Sebastian writes as you, in your voice, and never sends without your yes; Freya is your companion and coach, and looks after the home's comfort. Sebastian has no wake word yet: start a typed question with his name.

A persona you add or rename gets its own wake word: your server trains one, and every device loads it once it passes. Settings, Voice and wake words lists each trained word with its version, why a try failed, and buttons to go back to the previous version, stop training or retrain. You can also ask Tessaya, for example "does Maya wake you yet?" or "go back to the previous Nova model".

**Your team.** Settings → Voice → Personas makes new personas, tunes each one's dials, description, greetings and brain, copies them, and retires them to a bin you can restore from. **Hire from a sentence** drafts one from a description ("a grumpy Scottish chef who rates my cooking") for you to check before it joins. **Import card** brings in a Character Card (PNG or JSON) from apps such as SillyTavern: its description and greetings come in, while anything in the card meant to steer the model, or to make a persona private or change its brain, is left out. **Export card** in a persona's editor saves it as a card you can share. A persona's greetings, one per line, are what it may open with the first time you wake it each day. By voice: "hire me a cheerful cooking buddy", "import the card at ~/Downloads/rook.png" (a file on the machine running Tessaya's server, or an https link), "export Freya as a character card".

Change a persona's voice in Settings, Personas and voices, and press **Play** to hear it; **Default** puts it back. In T3's Settings → Voice, **Persona voices** does the same from any device, and **Voices on this machine** plays a sample of every one of Tessaya's 27 voices. Voices marked **Personal use** come from recordings without a commercial licence. With a Google key saved in Settings → APIs, a persona can also have a **cloud voice** (Gemini, British voices); it is spoken by Google and billed to that key, and when Google cannot be reached the persona speaks in its own voice. Stage directions in a reply, such as "_sighs_" or "(laughs)", are never read out: they become a breath, a soft laugh or a short pause, and "hmm" or "ugh" are said as sounds. Each persona is the front-matter (`name`, `wake`, `voice`, `cloud voice`, `role`, `model`, `effort`) at the top of its file in the operating-system pack folder. `model` and `effort` choose what that persona thinks on in its jobs, and the most it uses in conversation: the lead on `opus`, the others on `sonnet`, both at `medium`, unless you change them. In conversation a simple question (the time, what needs you, a yes) is answered on `haiku`, most sentences on `sonnet`, and only planning or a chain of actions on the persona's own model, so replies come sooner. To choose yourself, say "use Opus" (or Sonnet, Haiku), "think harder" or "go faster", or pick under **Model for conversation** and **Thinking effort** in Settings or **Model** in the tray menu; your choice holds, above any persona's own model, until you say "back to normal" or pick **Automatic**. An optional `tools` line (for example `tools: type_text, click_element, Read`) limits that persona to those tools; it can only take permissions away, never add any. `projects` (for example `projects: shop, site`) puts a persona on those projects' teams, and `leads` makes it a project's own lead, able to start, split, hand over and schedule that project's jobs (never cloud work, and a job it starts gets no folders of its own). Two projects can share a title: write `leads: shop@studio` for the shop project on the computer called studio; a bare `shop` counts only while one project has that title. Add `walled: shop` to the lead's file to wall a project's memories: only its team and Tessaya recall them. A question asking your yes names the persona that wants to act. Choosing **Quick** or **System voice** under **Voices** on the same page gives every persona that one voice.

The **Voice Playground** at the top of Settings → Voice plays anything you type in any engine and voice. To clone a voice, pick your microphone and record, or upload your own recording: 5 to 30 seconds of one person speaking somewhere quiet (**Show a script to read** gives you a passage). A level bar warns while you record if the mic clips or is too quiet, and a clip with too much room noise is refused. Then tick that it is your voice or that you have their permission, and press **Clone**, then **Try it** and **Save as**. Cloning runs on the machine Tessaya's server is on, never a third-party service, and the recording itself is not kept. Kyutai gates its cloning weights, so the first clone asks for a Hugging Face read token from an account that accepted their terms at huggingface.co/kyutai/pocket-tts. Saved clones stay on that machine, are never synced, and only you can speak in one; their lines are marked as synthetic speech. Your yes for each clone is listed under Brain → Always allowed: removing it silences that clone. You can also say "say good morning in Freya's voice" or "clone my voice from this recording".

**Your own profile.** Put how you think, decide and speak in `owner/voice.md` in the pack folder, a short version in `owner/likes.md`, and whole documents you want your personas to know in `owner/docs/`. A persona whose file says `owner: full` (Sebastian, by default) carries the whole profile in your conversations and writes as you; the others carry the short version, and `owner: none` leaves it out. Every persona can open a section of your documents when it matters, such as "what does my manual say about pricing?". Only your own turns get them, never a guest's. Keep the profile short, since it goes into every turn. When you correct how Sebastian sounds or decides, he keeps the correction as a memory.

When your household has a home server, it holds the one pack: edits on any of your computers reach it within a minute and come back to the others. A file changed in two places keeps the home server's copy. The first time a computer joins, any file that differs from the home's is kept in `.pack-before-sync` in its pack folder. Skill drafts stay on the computer that made them.

## Voice ID

Voice ID lets Tessaya know when it is you speaking. Turn it on in Settings, Voice and wake words, Voice ID. The first time, it downloads a 30 MB voice model. Then press **Make my voice profile** and read the three sentences shown, with voice on. If **Use your Wispr recordings** is on, Tessaya also reads up to 60 of your Wispr Flow recordings, once and read-only. Your profile is a list of numbers, not audio. While **Train her wake words on my voice** is on (Settings, Voice recordings), the sentences you read also go to your server to train wake words for new and renamed personas; turning it off deletes them there. **Re-enrol** makes it again and **Delete** removes it.

Under **People**, type someone's name and press **Add** while they sit with you. They say yes and read the lines shown. People you saved get read-only answers and can leave you a message, but they cannot make Tessaya act. Removing a person also removes what Tessaya remembers for them.

- With **Respond to other people** off (the default), voices Tessaya does not know are ignored.
- Anyone can cut in by talking over her, on every device; only her own voice coming back through the speaker is ignored. Voice ID then decides what their words may do, so a stranger can stop her and talk to her but cannot act for you.
- Your recognised voice can confirm everyday things, from 2 seconds of speech. Anything risky still needs the card on screen or on your phone.
- A very short reply ("yes", "stop") is too short to tell voices apart. It counts as unverified, and a risky yes then always needs the card.
- Until Voice ID knows it is you, Tessaya answers as she would a guest: nothing private, no actions on your accounts. She starts thinking at once and switches to your answer when your voice is confirmed before she speaks, so this costs no time.
- If the model or your profile is missing, Tessaya hears everyone as before, unless **Ignore everyone if Voice ID cannot run** is on.

## Household

Tessaya serves everyone who lives with you. In Tessaya's window, open **Memory**, then **Household**. Pick a role and type a name under **Add someone**: they get a code to pair their own phone, valid for a day. Then press **Enrol voice** beside them while they sit with you, so Tessaya knows their voice as theirs. You can also ask her by voice ("add my sister Maya as an adult", "who lives here?", "who's home?").

- **Roles**: an admin manages members and devices but never the owner; adults have their own memory, devices and asks; children are limited; guests can talk and nothing more. A new device of theirs never gets your computer's threads, terminals or files unless you give them **this computer** separately.
- Adding someone, raising a role and removing someone by voice is sent to your phone or desktop for a yes first.
- **Remove** signs them out everywhere at once and keeps their data for 7 days so they can export it; **Restore** undoes it until then. **Remove now** destroys their data at once, for a safety case.
- **Preferences for** shows how Tessaya talks to each person: what to call them, who answers, her voice, units, times, news and music. Everyone changes their own; the owner can change anyone's. Spell an unusual name ("Zaid, Z-A-Y-D") and she keeps the spelling.
- Adding people, changing roles and giving **this computer** need you to be sure it's you. On Windows, choose yourself under **Windows Hello confirms** once (your phone says yes to that; while you're the only one in the household, your first Windows Hello sets it for you), and from then on Windows Hello covers the next 5 minutes. Without it, type your PIN under **Confirm it's you with your PIN**, or say yes on your phone.

## People

Tessaya also gets to know guests. When a voice she doesn't know talks to her on the Tessel, she keeps a voiceprint of it (numbers, never audio) and recognises it next time, on any of your devices. At a natural moment she may ask their name, and anyone can introduce themselves ("I'm Ali"). When she hears them again she remembers what they talked about last time.

- **People she knows** is under **Memory**, **Household**. It lists everyone she knows by voice or from your memories. For each person it shows how she knows them and which memory says so, what they said lately, and how long she keeps them. It also shows her suggestions: two voices that may be the same person, someone new she has heard often, or one voice that sounds like two people. You can answer each one with a click.
- She remembers everyone she meets, including what they talked about, until someone asks her to forget. Anyone named is always kept, whether they introduced themselves, you named them ("remember that's my cousin Ali") or your memories mention them. A voice she can't put a name to stays as "Someone new" and she keeps suggesting you name it. Under **Voices she can't put a name to** you can have unnamed voices forgotten after 30, 90 or 365 days instead. Anyone can ask her to forget them, and you can ask her to forget someone else. She first says what would go and waits for a clear yes. A passing "forget it" or "never mind" forgets nobody. Forgotten people wait in **Recently forgotten** for 30 days (you can change this), where you can restore them, with what she understood of them. Ask her to forget one thing she understands of you ("forget that I hate football") and she says it back and waits for a yes; that fact waits in the same list, and "put that back" restores it. Only you can delete them for good or empty it, and only in Settings.
- By voice: "who was that?", "who is Ali?", "what did Sara and I talk about last time?", "who was at the party?", "forget her", "don't ask people their names". Only you can merge two people or forget someone.
- Set a TV or radio voice to **TV or radio** and she ignores it. She never tells one person what another said. Other members hear only how someone is related to you. A guest hears nothing about anyone else.

## Face check (Windows)

On Windows, Tessaya can also use your webcam. Turn it on in Settings, Privacy, **Face check**. It needs the face engine from face-unlock installed on the computer, and without it the switch stays greyed out. Then switch on **Your face** and look at the camera. Each person in the household gets their own switch: they look at the camera while it turns on, and that is their consent. Switching a face off deletes it at once, even with Face check off. You can do all of this by voice too.

- The camera only looks when Tessaya needs it: while a Windows Hello approval is open, before showing your private memories, and while she waits for a yes.
- If you step away for 10 seconds, the Windows Hello approval ends early.
- If someone else is in view, your private memories stay hidden and a spoken yes does not count. Click it instead.
- A face alone means "probably you". With your voice it can approve everyday asks. Risky ones always need Windows Hello, your PIN or your phone.
- After several failed checks in a row it rests, and **Turn back on** brings it back.

## Messages and announcements

People who live with you can message each other and make announcements through Tessaya. Messages are off until you turn them on: in Tessaya's window open **Devices**, then **Intercom**, and switch on **Messages and announcements**. The same page sets quiet hours, your do-not-disturb, who may drop in on you, and the emergencies. On your phone, **Messages** at `/tessaya` on your server has the same switch.

- Say it to her on any device: "tell the kids dinner's ready", "message Sara I'm running late", "tell everyone at home the car's here", "any messages?", "play it", "heart Sara's message".
- A message follows the person. It plays where Tessaya last recognised their voice in the past 10 minutes, and it shows on their own devices. If she can't reach them, it waits and she tells them the next time she hears them.
- An announcement plays aloud at once. If she doesn't know where they are, it plays in every room. "Tell everyone what you are" to the people around her is just said aloud, not announced.
- **Private** messages show only that they exist on a shared speaker, until Tessaya is sure it's that person.
- **Do not disturb**: "don't disturb me till three" and "I'm free". While it's on, messages wait quietly. Only an adult's urgent message sounds.
- A child's "urgent" never breaks anyone's quiet. Guests can't send messages.
- **Emergencies** ("fire, get out", "come downstairs now") are yours to define, on the **Intercom** page. For each one you choose who may set it off. Setting one off ("there's a fire, sound the alarm") plays it on every device through quiet hours and do-not-disturb, and repeats every 20 seconds until each person says "okay" or taps **Okay**. "False alarm" stops it everywhere. The same kind can sound again only after two minutes.
- Everything sent shows in Tessaya's activity log with who sent it and to whom. You see when others messaged, never what they wrote.

## Brain and usage

**Settings → Brain** in Tessaya's window is one table: for each kind of her work (talking, dictation cleanup, hard tasks, background learning and the rest) choose the login that pays, your Claude subscription or the Anthropic API key, the model and the effort, and optionally a login to use if the first one fails before she says a word. The spend guard on the same page lists what the API key may pay for; anything else is refused, never quietly moved to the key. **Hard tasks** sets when she moves a task to Opus: she asks, goes on her own up to a daily cap, or never, plus your own rules ("coding questions → Opus"). The **Usage** page shows what each kind of work used, on which login, by day: tokens on the subscription, dollars at list price on the key. Set a daily or monthly **API spend alert** there or by voice ("tell me if the API passes a dollar a day"); when one is reached, the desktop shows a notice. Ask "how much did the API cost this week?" to hear it.

**Prompt lab** (Settings → Brain, owner only) lets you try a persona's prompt before it goes live. Pick a persona to see its live prompt, write a variant or start from the live one, and save it under a name. Run up to three variants on Haiku, Sonnet or Opus (your subscription) over the standard scenarios, or over one message of your own. The replies show side by side, each scored. **Make live** puts a variant into the persona's file. **Roll back** puts back what was live before, and pressing it again undoes the rollback. By voice: "try my variant b for Alfred on Sonnet"; making one live by voice waits for your yes. Variants are files in the `variants` folder of your operating-system pack.

## Good to know

- **Stop** it by saying "stop", "quiet", "enough" or "cancel" while it talks. It hears those with no wake word and nothing else said over its voice.
- **Quiet speech** (Settings, Voice and wake words) is for whispering or a faraway microphone: Tessaya lifts what it hears and accepts a fainter wake word. It also lifts room noise and allows more false wakes, so it is off until you turn it on.
- **Mute** from the tray; the microphone is off while muted.
- **Written only** (tray, Answers) shows every answer on screen and plays nothing.
- A wake word that has no model on this computer stays off.
- On Linux and macOS the voice starts and hears the test phrase; the hold-to-dictate key and pasting into other apps were not tried there.

Related: [Dictation](./tessaya-dictation.md).
