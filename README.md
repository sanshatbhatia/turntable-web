# Turntable (web)

A landscape now-playing display for Spotify: album sleeve on the left, a
translucent record turning beside it, tonearm on the right.

Open it on a phone, sign in once, and add it to the home screen. It runs
entirely in the browser — there is no server, and your Spotify token is kept
in that browser's own storage and nowhere else.

Reading playback state and using the transport controls both require Spotify
Premium; that is Spotify's rule, not this page's.

## Lyrics

Synced lyrics come from [LRCLIB](https://lrclib.net), which is sent the song's
title, artist, album and length. They are drawn as a constellation, as branches
or as a wall of type (the constellations are real ones, taking turns with invented
ones); click the words to switch, and use − and + to nudge the
timing. The lines icon at the top right turns them off, and then nothing is sent.

## Beat lighting

On a computer, the bars icon at the top right makes the light follow the music.

- **The room** uses the microphone, so it hears music playing out loud on any
  device. The browser asks once.
- **This computer** is for headphones. Choose **Entire screen** and switch on the
  system audio option. The browser asks each time, and the picture is dropped.

Only loudness is measured; nothing is recorded or sent.

The light runs round all four borders in the cover's colours. With this off it
breathes slowly instead.

## Hiding the turntable

The disc icon at the top right puts the turntable away and gives the lyrics the
whole screen. The page remembers the choice.

## On a computer

In Chrome or Edge, open Settings on the page and choose **Install as an app** to
give it a window and an icon of its own.

Click or drag the track bar to play from that point. Click a record at the side to
play it; the strip scrolls to show more of the queue.

**Space** plays and pauses, **Page Up** plays the next song and **Page Down** the
previous one.

When a newer version is published, **Update ready** appears at the top of the
screen. Click it to load the new version. Settings also has **Check for updates**.

## Setup

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard).
2. Add this page's own URL as the Redirect URI, exactly.
3. Tick **Web API**, save, and paste the Client ID into the page.

## Why this exists

The better version of this is a native Android app that reads the phone's
media session directly — no account, no API, works with any player. This web
version is the fallback for when that is not an option.
