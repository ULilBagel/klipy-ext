UUID        := klipy-gifs@local.dev
SRC         := $(UUID)
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
MODULES     := indicator.js gifGrid.js klipyClient.js utils.js

.PHONY: all schemas install uninstall pack test clean

all: schemas

schemas: $(SRC)/schemas/gschemas.compiled

$(SRC)/schemas/gschemas.compiled: $(SRC)/schemas/*.gschema.xml
	glib-compile-schemas --strict $(SRC)/schemas

## Copy the extension into the user's extension directory.
install: schemas
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	cp -r $(SRC)/. "$(INSTALL_DIR)/"
	@echo "Installed to $(INSTALL_DIR)"
	@echo "Log out and back in (Wayland), then: gnome-extensions enable $(UUID)"

uninstall:
	gnome-extensions disable $(UUID) 2>/dev/null || true
	rm -rf "$(INSTALL_DIR)"

## Build a zip suitable for extensions.gnome.org / gnome-extensions install.
pack: schemas
	gnome-extensions pack --force \
		$(foreach m,$(MODULES),--extra-source=$(m)) \
		--extra-source=icons \
		--out-dir=. $(SRC)

## Exercise the extension in an isolated headless GNOME Shell against a mock API.
test: schemas
	dev/sandbox.sh dev/scenario-smoke.sh

clean:
	rm -f $(SRC)/schemas/gschemas.compiled *.shell-extension.zip
	rm -rf dev/out
