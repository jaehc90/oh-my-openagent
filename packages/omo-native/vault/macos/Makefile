BUILD ?= ../../../../.omo/plans/phase2-build
SWIFT := xcrun swiftc -swift-version 6 -warnings-as-errors -parse-as-library -module-cache-path "$(BUILD)/modules"
CORE := $(wildcard Core/*.swift)
PLATFORM := $(wildcard Platform/*.swift)

.PHONY: test
test:
	mkdir -p "$(BUILD)"
	$(SWIFT) $(CORE) $(PLATFORM) Tests/*.swift -o "$(BUILD)/vault-tests"
	"$(BUILD)/vault-tests"
