import { Socket } from "phoenix";
import LiveSocket from "phoenix_live_view/live_socket";
import DOMPatch from "phoenix_live_view/dom_patch";
import DOM from "phoenix_live_view/dom";
import { rootContainer, simulateJoinedView } from "../test_helpers";

// morphdom indexes the keyed nodes of the tree once when a patch begins, and
// again the subtree of an element onBeforeElUpdated returns. Only clones and
// subtrees changed by hooks need the second pass.
describe("indexing of the tree during a patch", () => {
  let socket: LiveSocket;

  afterEach(() => {
    jest.restoreAllMocks();
    socket.destroyAllViews();
    document.body.innerHTML = "";
  });

  // `depth` nested elements around a leaf; `version` changes an attribute of
  // every one of them, so each is morphed.
  const nested = (depth: number, version: string, leaf = "leaf") => {
    let html = `<p data-leaf>${leaf}</p>`;
    for (let i = depth; i > 0; i--) {
      html = `<div id="level-${i}" data-version="${version}">${html}</div>`;
    }
    return html;
  };

  // How often morphdom asked for the key of the leaf during one patch that
  // morphs all of its ancestors.
  const keyLookups = (depth: number, withCallback = false) => {
    socket = new LiveSocket("/live", Socket, {
      dom: withCallback ? { onBeforeElUpdated: jest.fn() } : {},
    });
    const root = rootContainer(nested(depth, "a"));
    root.setAttribute("data-phx-session", "session");
    const view = simulateJoinedView(root, socket);
    const leaf = root.querySelector("[data-leaf]")!;
    const destroyed = jest.spyOn(DOM, "isPhxDestroyed");

    view.performPatch(
      new DOMPatch(
        view,
        root,
        `<div id="root">${nested(depth, "b")}</div>`,
        new Set(),
        null,
      ),
      false,
    );

    const lookups = destroyed.mock.calls.filter(([el]) => el === leaf).length;
    expect(
      root.querySelector(`#level-${depth}`)!.getAttribute("data-version"),
    ).toBe("b");
    expect(root.querySelector("[data-leaf]")).toBe(leaf);
    jest.restoreAllMocks();
    socket.destroyAllViews();
    document.body.innerHTML = "";
    return lookups;
  };

  test("a node is not indexed again for each ancestor that is morphed", () => {
    const shallow = keyLookups(2);
    const deep = keyLookups(12);
    expect(deep).toBe(shallow);
  });

  test("a read-only DOM callback does not cause repeated indexing", () => {
    expect(keyLookups(12, true)).toBe(keyLookups(2, true));
  });

  test("reuses an input whose id is restored when its hook is removed", () => {
    socket = new LiveSocket("/live", Socket, {
      hooks: {
        Widget: {
          mounted() {
            this.el.querySelector("input")!.removeAttribute("id");
          },
          destroyed() {
            this.el.querySelector("input")!.id = "field";
          },
        },
      },
    });
    const root = rootContainer(
      '<form id="widget" phx-hook="Widget"><input id="field" name="field" value="old"></form>',
    );
    root.setAttribute("data-phx-session", "session");
    const view = simulateJoinedView(root, socket);
    const input = root.querySelector("input")!;
    expect(input.id).toBe("");

    view.update(
      {
        s: [
          '<form id="widget"><label><input id="field" name="field" value="new"></label></form>',
        ],
      },
      [],
    );

    const form = root.querySelector("form")!;
    expect(new FormData(form).getAll("field")).toEqual(["new"]);
    expect(form.querySelectorAll("#field")).toHaveLength(1);
    expect(form.querySelector("label > input")).toBe(input);
  });

  test("removes a child whose id was added by beforeUpdate", () => {
    socket = new LiveSocket("/live", Socket, {
      hooks: {
        Widget: {
          beforeUpdate() {
            this.el.querySelector("input")!.id = "field";
          },
        },
      },
    });
    const root = rootContainer(
      '<div id="widget" phx-hook="Widget"><input></div>',
    );
    root.setAttribute("data-phx-session", "session");
    const view = simulateJoinedView(root, socket);
    view.update({ s: ['<div id="widget" phx-hook="Widget"></div>'] }, []);
    expect(root.querySelector("input")).toBeNull();
  });

  test.each(["", "<input>"])(
    "reuses a child keyed by the global DOM callback (initial content: %j)",
    (content) => {
      let input: HTMLInputElement;
      socket = new LiveSocket("/live", Socket, {
        dom: {
          onBeforeElUpdated(from, to) {
            if (from.id === "widget" && to.hasAttribute("data-wrap")) {
              input =
                from.querySelector("input") ??
                from.appendChild(document.createElement("input"));
              input.setAttribute("data-phx-id", "field");
            }
          },
        },
      });
      const root = rootContainer(`<div id="widget">${content}</div>`);
      root.setAttribute("data-phx-session", "session");
      const view = simulateJoinedView(root, socket);
      view.update(
        {
          s: [
            '<div id="widget" data-wrap><label><input data-phx-id="field"></label></div>',
          ],
        },
        [],
      );
      expect(root.querySelector("label > input")).toBe(input!);
    },
  );

  test("a keyed node of a locked element's clone is still found", () => {
    socket = new LiveSocket("/live", Socket);
    const root = rootContainer(
      '<div id="locked"><ul id="list"><li id="one">1</li><li id="two">2</li></ul></div>',
    );
    root.setAttribute("data-phx-session", "session");
    const view = simulateJoinedView(root, socket);
    const locked = root.querySelector("#locked")!;
    const one = root.querySelector("#one")!;
    view.putRef([{ el: locked, lock: true, loading: true }], "hold", "click");

    // While the element is locked the patch goes to its clone: the keyed items
    // change places there, which needs the clone's own index.
    view.performPatch(
      new DOMPatch(
        view,
        root,
        '<div id="root"><div id="locked"><ul id="list"><li id="two">2</li><li id="one">one</li></ul></div></div>',
        new Set(),
        null,
      ),
      false,
    );
    expect(root.querySelector("#list")!.textContent).toBe("12");
    const clone = DOM.private(locked, "data-phx-ref-lock");
    expect(clone.querySelector("#list").textContent).toBe("2one");

    view.undoRefs(0, "hold");
    expect(root.querySelector("#list")!.textContent).toBe("2one");
    // The live item was moved, not replaced.
    expect(root.querySelector("#one")).toBe(one);
  });
});
