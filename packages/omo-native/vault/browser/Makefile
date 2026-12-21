BUILD ?= ../../../../.omo/plans/phase6-build
SWIFT := xcrun swiftc -swift-version 6 -warnings-as-errors -parse-as-library -module-cache-path "$(abspath $(BUILD))/cache"

.PHONY: test trial build
test:
	mkdir -p "$(BUILD)"
	$(SWIFT) Handoff.swift Tests.swift -o "$(BUILD)/browser-tests"
	"$(BUILD)/browser-tests"

build:
	mkdir -p "$(BUILD)"
	$(SWIFT) Handoff.swift Trial.swift -o "$(BUILD)/browser-trial"

trial: build
	"$(BUILD)/browser-trial"

.PHONY: fixture-test
fixture-test: build
	/usr/bin/python3 -I FixtureTests.py "$(BUILD)/browser-trial"
