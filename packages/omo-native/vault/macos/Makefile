BUILD ?= ../../../../.omo/plans/phase2-build
SWIFT := xcrun swiftc -swift-version 6 -warnings-as-errors -parse-as-library -module-cache-path "$(abspath $(BUILD))/swift-cache"
CORE := $(wildcard ../shared/*.swift)
PLATFORM := $(wildcard Platform/*.swift)

.PHONY: test shared
shared:
	mkdir -p "$(BUILD)"
	$(SWIFT) -typecheck $(CORE)

test: shared
	mkdir -p "$(BUILD)"
	$(SWIFT) $(CORE) $(PLATFORM) App/Action.swift Tests/*.swift -o "$(BUILD)/vault-tests"
	"$(BUILD)/vault-tests"

.PHONY: smoke signed
smoke:
	/usr/bin/python3 -I bundle.py "$(abspath $(BUILD))" smoke

signed:
	/usr/bin/python3 -I bundle.py "$(abspath $(BUILD))" signed

.PHONY: integration
integration: shared
	$(SWIFT) $(CORE) $(PLATFORM) Tests/FakeItems.swift Integration/Driver.swift -o "$(BUILD)/broker-fixture"
	/usr/bin/python3 -I Integration/Exercise.py "$(BUILD)/broker-fixture"
