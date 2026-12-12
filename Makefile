DENO=deno

FRONTEND_SOURCES := $(shell find src/frontend -type f \( -name '*.ts' -o -name '*.tsx' \))
LIB_SOURCES := $(shell find src/lib -type f \( -name '*.ts' -o -name '*.tsx' \))
CONTENT_SOURCES := $(shell find src/content -type f \( -name '*.ts' -o -name '*.tsx' \))
WORKER_SOURCES := $(shell find src/worker -type f \( -name '*.ts' -o -name '*.tsx' \))
.PHONY: chrome frontend worker pathScoreHook automationBackground mozilla

all: mozilla

mozilla: rosettastonks.xpi

rosettastonks.xpi: frontend worker pathScoreHook automationBackground static/* ./mozilla/manifest.json
	cp ./mozilla/manifest.json .
	zip -FS -r $@ manifest.json dist/ static/

chrome: frontend worker pathScoreHook automationBackground ./chrome/manifest.json
	cp ./chrome/manifest.json .
	for f in dist/frontend.esm.js dist/worker.esm.js dist/automation_background.js; do \
	  head -n 1 "$$f" | grep -q '^var browser = ' || sed -i '1i var browser = globalThis.browser ?? globalThis.chrome;' "$$f"; \
	done

frontend: ./dist/frontend.esm.js

worker: ./dist/worker.esm.js

pathScoreHook: ./dist/path_score_hook.js
automationBackground: ./dist/automation_background.js

./dist/automation_background.js: $(CONTENT_SOURCES) $(LIB_SOURCES)
	$(DENO) task build:automation-background

./dist/path_score_hook.js: src/content/path_score_hook.ts $(LIB_SOURCES)
	$(DENO) task build:path-score-hook

./dist/frontend.esm.js: $(FRONTEND_SOURCES) $(LIB_SOURCES)
	$(DENO) task build:frontend

./dist/worker.esm.js: $(WORKER_SOURCES) $(LIB_SOURCES)
	$(DENO) task build:worker

clean:
	$(RM) -r dist manifest.json rosettastonks.xpi
