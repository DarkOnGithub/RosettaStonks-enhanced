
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
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=as">অসমীয়া</
      </div>
    </div>
  </details>
</div>

# Rosetta Stonks

- [Introduction](#introduction)
- [Install](#install)
  - [Chrome](#chrome-based-browsers)
    - [Visual Guide](#chrome-based-browsers)
  - [Firefox](#firefox-based-browsers)
- [How to use](#how-to-use)
  - [Adding time](#adding-time)
    - [Foundations](#adding-time-in-foundations)
    - [Fluency builder](#adding-time-in-fluency-builder)
  - [Validating lesson](#validating-lesson)
    - [Foundations](#validating-lesson-in-foundations)
    - [Fluency builder](#validating-lesson-in-fluency-builder)

## Introduction

RosettaStonks is a browser extension that allows one to add time and validate
lessons on rosetta stone learning language platform.

> RosettaStonks, and your rosetta stone goes stonks.

## Install

### Chrome based browsers

➡️ **New to installing Chrome extensions manually?** Check out the [Step-by-Step Visual Guide](INSTALL_GUI.md) — includes helpful screenshots! 🖼️

#### 1. Using GitHub Release

To use the extension in a chrome-based browser, you need to:

- download the file `rosettastonks-chrome.tar.gz` from the latest release on
  your machine.
- create a folder named `rosettastonks` somewhere on your machine to store the
  extension
- run the following command in the `rosettastonks` folder.

```bash
$ tar xvzf /path/to/rosettastonks-chrome.tar.gz
```

2. Using nix package manager

Instead of the previous commands, if you are on a nix system **supporting
flakes**, you can run the following commands, which will install a folder
under the path `/tmp/rosettastonks` with all the files.

```bash
$ nix build --out-link "/tmp/rosettastonks" github:m1dugh/RosettaStonks#chrome
```

The folder is now installed under `/tmp/rosettastonks/`

**This part if for all users indepently of whether you are using github method
or nix method.**

In your browser:

- go to `chrome://extensions`
- check the `Developer mode` toggle
- click `Load unpacked`
- Select your `rosettastonks` folder

### Firefox based browsers

- download the file `rosettastonks.xpi` from the latest release.
- alternatively, if using nix package manager with flake support, your can run
  the following command.

```bash
$ nix build --out-link "/tmp/rosettatonks.xpi" github:m1dugh/RosettaStonks#mozilla
```

- go to `about:debugging#/runtime/this-firefox` in your browser
- click the settings button and go to `Debug addons`.
- click `Load Temporary Add-On`
- select the `/tmp/rosettastonks.xpi` file in the file picker.

_Warning: This method only installs the extension temporarily, meaning that if
you close your browser, the addon will be uninstalled. This is due to firefox
policies not allowing unverified extensions to be used._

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
available activities, varied independently by ±5%. The page hook keeps the
latest `path_score` body for that activity, changes only `delta_time`, and
sends at most one request when the activity is left, if any score update was
generated. Later `path_score` requests for
the same activity in that tab session are suppressed; `path_step_scores` are
unchanged. While a request is queued, the page receives an empty synthetic 200
response. The popup counter reports modified `delta_time` requests sent through
the selected lesson. Disabling the option flushes a queued request unchanged;
subsequent requests, including retries of that activity, pass through normally.

This changes timing data stored by Rosetta Stone. Keep the option disabled
unless you are authorized to modify the account's learning records. Manual
estimates and request logs are session-only. The diagnostics log keeps at most
200 records; use **Clear log** to remove only diagnostics data.

## Building the application

### Building the worker

The worker can be packaged using the following command

```
$ deno task build:worker
```

Which creates the packaged file `/dist/worker.esm.js` which is the packaged
file for the worker.

### Building the frontend

The frontend can be packaged using:

```
$ deno task build:frontend
```

This creates `/dist/frontend.esm.js`.

### Building the path-score hook

The document-start hook can be packaged with:

```
$ deno task build:path-score-hook
```

This creates `/dist/path_score_hook.js`. `make chrome` and `make mozilla`
include it automatically.

## Packaging the extension

### Chrome

To package the extension for chrome, the following command can be ran:

```
$ make chrome
```

### Firefox

To package the extension for firefox, the following command can be ran:

```
$ make mozilla
```

Which will produce `rosettastonks.xpi`, the file for the extension that can be
loaded in firefox.

📸 Prefer visuals? Check out the [Chrome Installation Guide with Images](INSTALL_GUI.md)
