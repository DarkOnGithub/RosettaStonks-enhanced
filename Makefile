DENO=deno

.PHONY: chrome frontend worker pathScoreHook mozilla

all: mozilla

mozilla: rosettastonks.xpi

rosettastonks.xpi: frontend worker pathScoreHook static/* ./mozilla/manifest.json
	cp ./mozilla/manifest.json .
	zip -FS -r $@ manifest.json dist/ static/

chrome: frontend worker pathScoreHook ./chrome/manifest.json
	cp ./chrome/manifest.json .
	sed -i 's/\<browser\>/chrome/g' dist/*.esm.js

frontend: ./dist/frontend.esm.js

worker: ./dist/worker.esm.js

pathScoreHook: ./dist/path_score_hook.js

./dist/path_score_hook.js: src/content/path_score_hook.ts src/lib/path_score.ts
	$(DENO) task build:path-score-hook

./dist/frontend.esm.js: src/frontend/* src/lib/*
	$(DENO) task build:frontend

./dist/worker.esm.js: src/worker/* src/lib/*
	$(DENO) task build:worker

clean:
	$(RM) -r dist manifest.json rosettastonks.xpi
