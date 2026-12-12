
<div align="right">
  <details>
    <summary >🌐 Language</summary>
    <div>
      <div align="center">
        <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=en">English</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=zh-CN">简体中文</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=zh-TW">繁體中文</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ja">日本語</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ko">한국어</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=hi">हिन्दी</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=th">ไทย</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=fr">Français</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=de">Deutsch</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=es">Español</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=it">Italiano</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ru">Русский</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=pt">Português</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=nl">Nederlands</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=pl">Polski</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ar">العربية</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=fa">فارسی</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=tr">Türkçe</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=vi">Tiếng Việt</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=id">Bahasa Indonesia</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=as">অসমীয়া</a>
      </div>
    </div>
  </details>
</div>

# Rosetta Stonks

- [Introduction](#introduction)
- [Install](#install)
  - [Chrome-based browsers](#chrome-based-browsers)
  - [Firefox](#firefox-based-browsers)
- [How to use](#how-to-use)
  - [Adding time](#adding-time)
    - [Foundations](#adding-time-in-foundations)
    - [Fluency builder](#adding-time-in-fluency-builder)
  - [Validating lesson](#validating-lesson)
    - [Foundations](#validating-lesson-in-foundations)
    - [Fluency builder](#validating-lesson-in-fluency-builder)
- [Tracking diagnostics](#tracking-diagnostics-and-curriculum-timing)
- [Development](#development)
  - [Prerequisites](#prerequisites)
  - [Build](#build)
- [Help](#help)

## Introduction

RosettaStonks is a browser extension that allows one to add time and validate
lessons on rosetta stone learning language platform.

> RosettaStonks, and your rosetta stone goes stonks.

## Install

### Chrome-based browsers

Download the [latest Chrome release](https://github.com/m1dugh/RosettaStonks/releases/latest/download/rosettastonks-chrome.tar.gz), then extract it into a folder:

```bash
mkdir -p ~/rosettastonks
tar -xzf /path/to/rosettastonks-chrome.tar.gz -C ~/rosettastonks
```

In Chrome or another Chromium-based browser, open `chrome://extensions`, enable
**Developer mode**, choose **Load unpacked**, and select the extracted folder
(the one containing `manifest.json`). For a Nix flake installation, build the
same unpacked extension with:

```bash
nix build --out-link /tmp/rosettastonks github:m1dugh/RosettaStonks#chrome
```

Select `/tmp/rosettastonks` in the browser. The [Chrome installation guide](INSTALL_GUI.md)
also has screenshots.

### Firefox-based browsers

Firefox **140.0 or newer** is required. The signed [latest Firefox release](https://github.com/m1dugh/RosettaStonks/releases/latest/download/rosettastonks.xpi)
can be installed persistently: open `about:addons`, open the gear menu, choose
**Install Add-on From File**, and select the downloaded XPI.

A locally built or Nix-packaged XPI is unsigned and must be loaded temporarily.
Build one with `make mozilla`, or use the Nix flake:

```bash
nix build --out-link /tmp/rosettastonks.xpi github:m1dugh/RosettaStonks#mozilla
```

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**,
and select `rosettastonks.xpi` (for the Nix build, `/tmp/rosettastonks.xpi`).
Temporary add-ons are removed when Firefox closes.

## How to use

### Adding time

#### Adding time in Foundations

To add time on `foundations` product, you need to go to your exercises, and
click ignore or resolve one question at least. Once this is done, a time field
should appear on the extension page on which you can add your time.

#### Adding time in Fluency builder

To add time on `fluency builder` product, you need to go to your exercises, and
answer at least one exercise. If the add time field does not appear, it means
that no time request was caught, you need to refresh the question and answer it
once again. To have the time added, you need to finish the lesson you used to
add time.

_Note: If you don't see the add time field, it means that the actions you took
on Rosetta stone website did not lead to adding legitimate time, and therefore,
you need to answer other questions._

### Validating lesson

#### Validating lesson in Foundations

To validate a lesson, one needs to start a lesson, and go through all of the
questions through the `ignore` button on the bottom right. Once all the
questions have been seen, clicking the `validate lesson` button should validate
the lesson. If not, go back to your home page, click on the same lesson, it
should ask you `Do you want to continue or reset ?`, you can choose both, and
validate lesson again until it works. It should work after 3/4 times maximum.

#### Validating lesson in Fluency builder

Right now, the validate lesson feature is not available on rosetta stonks.

## Tracking diagnostics and curriculum timing

The popup records a bounded, session-only log of Foundations `path_scores` and
`path_step_scores` requests, with timestamps, IDs when present, observed
`delta_time`, scores, HTTP status, summaries, and JSON/CSV export.

The curriculum panel lists activities in the selected lesson and reads their
visible recommended times. Enter and validate whole-minute estimates where a
time is missing. Scanning and starting remain explicit user actions; the
extension does not answer exercises or start them automatically.

Timing payload modification is off by default. When enabled, every available
activity needs a recommended or manual estimate. Each explicit **Start**
assigns that activity the lesson's estimated total divided equally among
available activities, varied independently by ±5%. The first `path_score` for
an activity is sent immediately with only `delta_time` changed, and the page
receives its real server response. Later `path_score` requests during that page
lifetime reuse the cached response instead of reaching the server again;
`path_step_scores` are unchanged. After a page reload, requests pass through
normally if the real response cache is no longer available. The popup counter
reports modified `delta_time` requests sent through the selected lesson.
Disabling the option lets subsequent requests, including retries, pass through
normally.

This changes timing data stored by Rosetta Stone. Keep the option disabled
unless you are authorized to modify the account's learning records. Manual
estimates and request logs are session-only. The diagnostics log keeps at most
200 records; use **Clear log** to remove only diagnostics data.

## Development

### Prerequisites

Use Deno 2.x and GNU Make. The Firefox XPI target also requires `zip`; run
`nix develop` to enter the project's flake-provided development shell.

### Build

Build any of the four bundles directly with its Deno task:

```bash
deno task build:frontend
deno task build:worker
deno task build:path-score-hook
deno task build:automation-background
```

These create `dist/frontend.esm.js`, `dist/worker.esm.js`,
`dist/path_score_hook.js`, and `dist/automation_background.js`, respectively.
To assemble the extension packages instead, run:

```bash
make chrome
make mozilla
```

`make chrome` builds an unpacked Chrome extension in the repository root;
`make mozilla` creates `rosettastonks.xpi`.

## Help

For installation screenshots, see the [Chrome installation guide](INSTALL_GUI.md).
To report a problem or request help, [open a GitHub issue](https://github.com/m1dugh/RosettaStonks/issues/new/choose).
