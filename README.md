# Guitar Buddy

**Live:** https://aneesh-123.github.io/guitar-buddy/ (opens `web/play.html`). Before pushing, run `node tools/stamp.js`: it versions every module URL so browsers don't keep running old code after an update (the version shows at the bottom of the page).

## The main page: play the song, find the trouble spots

Pick a song, press Start, and play it from the first note at your own pace. It follows you through the tab.
After each run-through it lists **trouble spots**: notes where you played a wrong note, got skipped past, or
**paused** much longer than your usual pace (hesitation works even when the listener misses a note). A spot only
appears when a problem shows up more than once: in two runs, or twice in one run, so one mis-hear doesn't send you
off to practise the wrong bit. Only the last 3 runs count, so fixed spots drop off. **Practise this part** loops just
those notes (with the move into them) until you play it cleanly twice in a row, then sends you back to the full
song. ▶ Hear it plays the part. Runs are remembered per song in the browser. The "ignore quiet sounds" level is set
automatically from how loud you play (about 15 dB below your usual notes, at least 6 dB above the room).
Logic: `src/coach.js` (`summariseRun`, `findTroubleSpots`).

## My Songs (song library)

`web/library.html`: paste a YouTube link, a tab, or any song link and it becomes a card (title guessed from the
video title, the tab's first line, or the link). Open a card for notes, tabs, videos and links. **Practise** on a
tab opens it on the play-along page. Pastes for the same song are grouped even when names differ
(word match ignoring order, case and filler like "guitar lesson"); each grouping can be undone, items can be moved,
songs merged, and older look-alike cards get a "Group them" suggestion. Stored in the browser (`localStorage` key `gb-library`), with backup download/load.

The pages below (Follow the song, video lesson, note check, proofs) are the older test bench.

# Phase 1: can it hear you?

The listening part of the guitar teacher, running entirely in the browser (Web Audio, no
server, no dependencies). It does three things:

1. **Note detector**: names single guitar notes live, about 80 ms after the pluck, and ignores talking.
2. **Riff capture**: turns a played riff into a note list with onset times and compares it to a tab.
3. **Silent auto-tuning**: learns how far each string is off while you play, so a slightly
   detuned string doesn't count as a wrong note. It only speaks up when a string is more than 50 cents off.

The page in `web/` is a bare-bones test bench for checking these with a real guitar. It is not the app UI.

## Run it

Needs Node 18+ (no `npm install`, there are no dependencies).

```
cd phase1
node tools/serve.js          # then open http://localhost:8000/web/ in Chrome, Edge or Firefox
npm test                     # 36 automated tests on synthetic audio (~20 s)
npm run eval                 # accuracy table on synthetic audio
node tools/analyze-wav.js take.wav --tab riff.txt --debug   # re-run detection on a recording
```

No Node? `python3 -m http.server 8000` from the `phase1` folder works too. The page must be opened
from `localhost`, because browsers only allow the mic on localhost or https.

**Mic setup:** the page turns off echo cancellation, noise suppression and auto-gain, because they
mangle guitar notes. A laptop's built-in mic is fine. Keep speakers quiet or use headphones.
The level bar should move clearly when you play but not sit at full.

## Simplest test: Note check (start here)

Open http://localhost:8000/web/single.html (or double-click `start.bat` and click "Note check").
It shows one string and fret. Play it. It shows ✓ and moves on, or "heard X" if you played
something else. If you played it right and it didn't react, press "I played it right, it didn't
notice", which counts as a miss. Do 20-30 notes. Every so often, play one fret off on purpose: it
should never give that a ✓.

This works like lesson apps (Simply Guitar, Yousician): it already knows which note it is waiting
for, so it only has to answer "is that this note?" rather than "which of 45 notes is this?".
`src/follow.js` (`TabFollower`) does it, for one note or a whole tab, and waits on each note
until it's played.

On synthetic audio (`node tools/eval-single.js`, 100 trials each): right note accepted 100/100
in a quiet room, with a string 30 cents flat, and with talking 6 dB quieter; 94/100 with talking
as loud as the guitar. One fret off, two frets off or an octave off: 0/100 accepted in a quiet
room, about 5-10/100 wrongly accepted when talking over it. It answers about 100 ms after the pluck.

## Follow the song

http://localhost:8000/web/follow.html (`start.bat` opens it). Pick a song (six easy public-domain
melodies in open position, written out in `tools/make-songs.js`) or paste your own tab. The whole tab
stays on screen; the current note is highlighted and it waits until you play it. Notes that needed
several tries, or that it didn't catch, get a highlight and are listed at the end as trouble spots.
If you play on past a note it didn't catch, it notices (the next 1-2 notes) and catches up.
Below the tab, a fretboard shows the note to play (blue ring) and what you actually played: green when right, red when wrong, with a hint like "Right string, 1 fret too high". Since sound alone can't say which string you used, a wrong note is drawn at the most likely spot near the target. Grey = just heard, not judged yet.
"Ignore quiet sounds" raises the loudness a pluck needs above the room's background.
"Save last 2 min as WAV" keeps a recording for tuning.

## Learn in sections (default mode on Follow the song)

The song is split into short phrases of 4-8 notes, at bar lines (`src/sections.js`). The steps go
phrase 1, phrase 2, 1-2, phrase 3, 1-3 ... and the last step is the whole song. Only the current
step is lit up on the tab; the rest is dimmed.

- **▶ Hear it** plays the step with a synthesized guitar (slow / medium / normal), lighting up each note
  on the tab and fretboard. While it plays, the listener ignores the mic so it doesn't count the speakers.
- Play the step; when you reach the end it loops back to the start. **2 good run-throughs** move you on.
  "Good" allows one slip per 8 notes (a wrong note, a note it didn't catch, or a skip), because the
  listener itself sometimes misses a right note.
- **That was right, count it** counts the current run as good when it missed you. **Skip to next step**
  and the step buttons jump around. Passed steps get a ✓.
- At the end it names the phrases that took the most tries (a rough trouble-spot signal).

"Whole song" in the mode menu is the old behaviour.

## Soft notes

A quiet pluck often makes no clear loudness jump, so the onset-based check never runs. `TabFollower` now also
listens for the expected note itself every 30 ms (`soft*` settings in `FOLLOW_DEFAULTS`). It accepts the note when
three looks in a row show that pitch, steady within 20 cents, and the pitch is new: it came after a quiet moment,
the sound got 3 dB louder, or the pitch just appeared with a sudden level change. A note that is still ringing
doesn't count as the next one, even when the tab repeats it, unless the level jumps (a re-pluck).

Synthetic songs with 40% of notes 12 dB quieter, in light room noise: 112 of 510 notes missed before, 2 after.
At 20 dB quieter: 135 before, 13 after. Wrong-note and talking checks are unchanged. One weakness was already
there and is still there: talking in the same pitch range as the note it's waiting for can sometimes pass that note.

## Video lesson

Below the fretboard on Follow the song: paste a YouTube link and press Load video (needs internet; some
videos don't allow playing outside YouTube).

**Linking it to the tab (Auto-link):** press 🎧 Auto-link while it plays. Chrome asks what to share: pick this tab and
tick "Share tab audio". The video plays, and a second note follower listens to the video's own sound instead of the
mic, marking the video time of each tab note it hears (a hit's time = video time now minus how long ago, in audio,
the note started). It stops at the end of the tab. Nothing is recorded or saved except those times. Start the video
at the part you want linked (e.g. the full play-through). In a browser test with a simulated lesson, all 30 notes of
Ode to Joy were linked within 0.06 s. It will struggle with a backing track, or when the teacher plays it
differently from the tab.

Once linked, click a note or drag across several and the video jumps there and loops it. "🎬 Watch it" in the
sections box plays the current step. The note the video is at is shown in orange on the tab. While the video
plays the mic is ignored. The link and marks are remembered per tab in the browser.

## Testing each proof with a real guitar

### Proof 1: names single notes (goal: 18/20, even while talking)
1. Start mic, then press **New round** in the Proof 1 box.
2. Play the note shown, on any string. Pluck it normally; let it ring briefly.
3. **Talk while doing it** (count out loud, describe what you're doing). Do at least one round silent
   and one round talking.
4. If it doesn't react to a note, press **Skip (it missed my note)**, which counts as a miss.
5. After 20 notes it shows PASS if 18 or more were right.

Also worth trying: just talk or sing with the guitar muted for 30 s and watch the log. Ideally nothing
appears. "took back" lines mean it first named a note, then realised it was a voice.

### Proof 2: riff capture (goal: matches the tab 5/5)
1. Paste a tab into the box (6 lines, high e on top; the default riff works). `h`, `p`, `/`, `\`
   before a fret mark hammer-ons, pull-offs and slides.
2. Press **Record try**, play the riff, stop. It stops by itself after 2 s of quiet.
3. It shows MATCH / NO MATCH, each note's result, and a running tally. Do 5 tries.

### Proof 3: silent auto-tuning (goal: a slightly detuned string doesn't break Proof 2)
1. Play the riff in Proof 2 once in tune, so it learns your guitar.
2. Detune one string used by the riff a little (around a quarter of a semitone, roughly 20-30 cents)
   and play the riff again. It should still MATCH and the tuning table should show that string's offset,
   but no warning.
3. Detune it a lot (around half a semitone). Notes on that string should still count, shown as
   "detuned", and a warning like "Your G string sounds about 55 cents flat" should appear.
4. **Reset tuning memory** before retuning.

### If something fails
Press **Save last 60 s as WAV** right after it happens and keep the file. Running
`node tools/analyze-wav.js take.wav --debug` shows every note and every ignored sound with the reason,
which is the fastest way to tune the thresholds on real audio.

## Results on synthetic audio (`npm run eval`)

Synthetic plucked strings, synthetic speech (gliding pitch, plosives) and singing (vibrato). 5 runs of
20 random notes per row. "Voice -12 dB" means the voice is 12 dB quieter than the guitar on average,
and it talks over every single note.

| Scene | Notes right | Wrong pitch | False notes |
|---|---|---|---|
| Guitar only | 100/100 | 0 | 0 |
| + talking, -12 dB | 94/100 | 0 | 2 |
| + talking, -6 dB | 77/100 | 5 | 7 |
| + talking, same loudness | 49/100 | 6 | 6 |
| + singing with vibrato, -6 dB | 90/100 | 2 | 4 |
| Talking alone, 100 s | n/a | n/a | 7 |
| Singing alone, 100 s | n/a | n/a | 0 |

All test riffs (open position, fast 150 ms notes, hammer-ons/pull-offs, high strings, one string 30 or
60 cents flat, whole guitar 30 cents flat) match the tab 5/5.

**What this means:** with quiet talking it clears the 18/20 bar. When the voice is as loud as the
guitar *at the moment of the pluck*, notes get missed (it stays quiet rather than naming a wrong note).
Real use is usually easier than these tests, because people pause while they pluck and the guitar is
closer to the mic. The real-guitar test is what decides it.

## How it works

Per 5 ms of audio (`src/detector.js`):

- **Onset**: a sudden jump in "bright" loudness (pre-emphasised, which highlights the pick click).
- **Is it a pluck?** A candidate only becomes a note if it has a fast attack (within 15 ms), a steady
  pitch right after (no glide over 200 cents/s, no wobble), and its loudness decays instead of swelling.
  Speech fails these: vowels swell in over 30-80 ms and their pitch glides.
- **Pitch**: YIN (`src/yin.js`) on a 43 ms window. If a voice or a ringing note confuses it, the
  detector compares the spectrum just after the onset with the one just before (`src/spectral.js`) to
  find the note that *appeared*, and tracks that instead.
- **Verification**: for 250 ms after naming a note it keeps checking. If the pitch slides between
  semitones or the loudness swells, it sends `notecancel` (it was a voice).
- **Legato**: a steady new semitone without a pick attack becomes a `legato` note (hammer-on, pull-off, slide).
- **Re-plucks** of the note that's still ringing only count if the new energy lands on that note's
  harmonics (so a "t" sound over a ringing string isn't a new note).

Why YIN rather than CREPE or Basic Pitch: it is accurate to a couple of cents on guitar, uses roughly
5-7% of one CPU core in plain JavaScript, needs no model download, and the hard part here was telling plucks
from voices, which is about timing and stability rather than pitch. CREPE could be added later behind the
same interface if real recordings show pitch errors.

## Output format (for comparing with tabs later)

`NoteDetector` emits events (`onEvent` callback and return value of `process()`):

```js
{ type: 'noteon',  note }      // a note was named
{ type: 'noteoff', note }      // it ended; note.duration is set
{ type: 'notecancel', note, reason }   // a note named <250 ms ago was actually a voice
{ type: 'rejected', time, reason, features }   // debug: a sound that wasn't counted

note = {
  id, midi: 55, name: 'G3', freq: 196.1,
  midiFloat: 55.03,       // raw pitch, before tuning correction (used for matching + tuning)
  cents: 3,               // offset from the named note
  time: 12.345,           // onset, seconds since the stream started
  latencyMs: 80,          // how long after the onset it was named
  duration: 0.42,         // filled in at noteoff
  technique: 'pick' | 'legato',
  positions: [{ string: 4, fret: 5 }, { string: 3, fret: 0 }, ...],   // where it can be played
  features: { ... }       // attack, stability etc., for debugging
}
```

`parseTab(text)` gives `[{ index, string, fret, midi, name, technique, chord }]` in playing order.
`compareToTab(played, expected, { tuning })` aligns them (edit distance, so one slip doesn't cascade)
and returns `{ pass, correct, total, ops: [{ type: 'match'|'detuned'|'wrong'|'missed'|'extra', expected, played, centsOff }], summary }`.
Notes are compared by pitch, so the same note on a different string still counts.

## Limits worth knowing

- **One note at a time.** Chords and strums aren't separated. In a tab, a chord counts if any of its
  notes is heard.
- **Vibrato or bends in the first 250 ms** of a note can get it taken back as "voice".
- **Talking right over the pluck at the same loudness** loses notes (see the table).
- A **sung note with a hard consonant** ("ta") can occasionally pass as a pluck.
- **Alternate tunings**: the detector doesn't care, but `parseTab` assumes standard tuning unless you
  pass one (`parseTab(text, { 1: 62, ... })`). A whole guitar tuned a half-step down reads as notes a
  semitone lower; that needs a tuning setting, not auto-correction.
- All thresholds are in `DEFAULTS` in `src/detector.js`, each with a comment. Real recordings will
  probably want a few of them nudged.

## Files

```
src/detector.js   NoteDetector: onsets, pluck-vs-voice, pitch, legato, events
src/yin.js        YIN pitch (FFT-based)
src/spectral.js   onset-difference spectrum pitch, harmonic fit
src/tuning.js     TuningEstimator (silent auto-tuning)
src/tab.js        ASCII tab parser
src/compare.js    played notes vs tab
src/follow.js     TabFollower: checks for the expected note (note check page, follow-the-tab)
src/sections.js   SectionPlan: phrases and steps for learn-in-sections
src/videosync.js  VideoSync: tab note <-> video time links (video set aside for now)
src/coach.js      run summaries, hesitation, trouble spots
web/play.html     the main page
src/riff.js       RiffCapture
src/notes.js      note names, midi, fret positions
src/wav.js        WAV read/write
web/              test pages: single.html (note check), index.html (proofs 1-3)
test/             node:test suites + synthetic guitar/voice generator
tools/            serve.js, eval.js, analyze-wav.js
```
