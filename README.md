# Garamut Radio

Open [the local station](http://127.0.0.1:4178) and click **Tune in**. Open it in a second browser window to join the same broadcast. Visit **Collection** while the radio plays, select a track to start a personal queue, then use **Back to radio** to rejoin the live program. The initial library contains the two supplied originals, River Light and Copper Sky.

## Run on a Mac or Linux

Node.js 22 or newer and FFmpeg are required. The server finds FFmpeg on your PATH or uses the binary that prepared the samples when that binary is present in the original workspace. Set `FFMPEG_PATH` to an absolute executable path to use a specific version.

```sh
npm ci
npm run local
```

The encoder needs about six seconds to fill the first live playlist. Ctrl+C stops the application and its encoder. Run `npm start` to start an existing build. Set `PORT` to choose another port. The default binds to loopback. To test on local Wi-Fi while the Mac preview is running, start a second server with `PORT=4180 GARAMUT_LAN=1 npm start` and open the Mac's LAN IP on port 4180 on both devices. LAN mode serves the original sample station and sample collection. It leaves local uploads, edits and Admin on the Mac.

## Manage music locally

Open [Admin](http://127.0.0.1:4178/admin) from the header. This preview trusts requests coming from the Mac through loopback. A hosted deployment needs its own account and access controls.

1. Choose **Import folder** for a release or a folder of releases. For example, `Music/Artist/Album/CD 2/03 Track.mp3` supplies an album, disc and track number when tags are missing. Tagged values take precedence. The album page lists discs in order and plays them in sequence. You can pause between tracks, resume in the same tab, or reselect the folder later to skip exact copies already imported.
2. **Choose files** and file drop also accept individual tracks. Accepted formats are MP3, FLAC, WAV, M4A, AAC, Ogg, Opus and AIFF. Each file can be up to 100 MiB and 30 minutes. The importer fills in available tags and looks for a front cover embedded in the file.
3. Open **Artwork review** to approve a cover from the folder, upload your own, or use **Find covers online** to search MusicBrainz and the Cover Art Archive. A standalone `cover.jpg`, `folder.png` or `front.webp` beside a release becomes a suggestion when it can be matched to one album. Online search sends the album title and album artist. Approving or uploading a JPEG, PNG or WebP updates every disc. New covers can be up to 10 MiB and 24 megapixels.
4. Use **Edit** to correct track details. Turn on **In rotation** when you want a track on the radio. New uploads start as **Collection only**. Listeners rejoin once the updated stream is ready. With every track removed from rotation the station goes off air.
5. Use **Manage albums** to change the title, album artist, year or genre across every disc. Individual track artists, titles, disc numbers, and track numbers stay with their tracks. The same dialog can add or remove every track in the album from rotation in one operation.

The app keeps original uploads, playable copies, covers and catalog changes under the project's ignored `data/` directory. Set `GARAMUT_DATA_DIR` to use a different local directory. Back up this directory along with your originals if you want to preserve changes. The two demo tracks are included on first run.

## Saved listening and device sync

Collection brings back your last track and position as a paused player. Open a track's options for **Add to playlist**, or use **Save queue as playlist** from the queue. Saved playlists appear under **Collection → Playlists**. The mini-player's shuffle button keeps the current track playing and shuffles the rest of the queue.

Open the sliders icon in the header for **Listening settings**. Choose **Set up sync** on the first device, then enter its one-time code under **Link this device** on the second. Both devices must reach the same running station. Favorites, playlists and the last collection position are shared. Press play on the second device to continue. Playback already in progress on either device keeps running. For phone testing, the local Wi-Fi demo serves the sample library and keeps its listening profiles separate from the Mac-only preview. The playback code links a listening profile and does not grant Admin access.

**Listening settings** also has a sleep timer for 15, 30 or 60 minutes. Collection playback offers **End of album** for the current album in the queue, including consecutive discs. The timer affects only the device where you set it.

## Verify playback

```sh
npm run build
npm test
npx playwright install chromium webkit
npm run test:browser
```

Run browser tests against an already running server with `USE_RUNNING_SERVER=1 npm run test:browser`. The longer test follows an entire track boundary, including the cover change and play history. For a visual comparison see the Night Studio mockups in the workspace's original handoff.

## Private pilot

Use a dedicated PostgreSQL database and a private S3-compatible bucket. Copy `.env.pilot.example` to `.env.pilot`, set the database, bucket and credentials, then run:

```sh
npm run build
node --env-file=.env.pilot apps/api/server.mjs
```

On a new database, Garamut seeds the two demo tracks and covers into the bucket. Catalog edits and rotation live in PostgreSQL with accounts, sessions, favorites, playlists and resume positions. Uploaded originals and playable audio, waveform data and covers go into the private bucket. The server checks the session before streaming any audio or artwork, including direct range requests and HLS segments. PCM for the current and next radio tracks and the HLS buffer live in temporary files and are rebuilt when the server starts.

Use **Admin → Invite a member** to choose **Listener** or **Admin**, then create and copy the link. The recipient sets a password and receives the selected role. Invitations can be used once and expire after 24 hours. A new invitation for a pending email replaces the previous link and its role. A trusted shell can also issue an invite or reset an account. The reset command disables the existing password and revokes that account’s sessions before issuing a new link.

```sh
node --env-file=.env.pilot scripts/pilot-account.mjs invite admin admin@example.test
node --env-file=.env.pilot scripts/pilot-account.mjs invite listener listener@example.test
node --env-file=.env.pilot scripts/pilot-account.mjs reset listener@example.test
```

Keep the loopback preview and private pilot on different ports. `GARAMUT_SITE_URL` is the exact address accepted by the pilot. The Render Blueprint uses PostgreSQL and a small persistent disk at `/var/data` for the two demos. The S3 adapter remains available for a larger library. Admission is by invitation. Sign in with the same account on both devices to sync listening state. Existing local preview profiles and collection changes are separate from the private pilot.

The pilot runs a single app and encoder per PostgreSQL database. A restart creates a new broadcast generation and warms the playlist again. For the local API integration test, point an isolated env file at a local PostgreSQL database and an S3 bucket or media directory ending in `-test`, set `GARAMUT_PILOT_TEST=1`, and run `node --env-file=.env.pilot-test --test tests/pilot-api.test.mjs`.

## Architecture

Fastify serves the built React application, catalog, cover art and seekable MP3 files. The station shuffles the enabled tracks on the server and feeds one continuous AAC HLS stream with dated segments. Each enabled track plays once per pass. Adjacent passes have different orders when there are at least three tracks, with no immediate repeat at the boundary. Two tracks alternate and a single track repeats. The encoder keeps running across passes, and the station uses the PCM sample positions to align the title and cover with the audio. Catalog requests use independent files and HTTP range requests. Both modes share one persistent audio element.

The private pilot supports PostgreSQL with a persistent media directory or an S3-compatible store. Before importing the full library, size and test long-term media storage and restore procedures. Import jobs that run without an open browser and a station service that persists its schedule remain future work.
