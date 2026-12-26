import "@testing-library/jest-dom/vitest";

// Polyfill native HTMLDialogElement methods for jsdom so @zebra/core Modal works cleanly in unit tests
if (typeof HTMLDialogElement !== "undefined") {
  if (typeof HTMLDialogElement.prototype.showModal !== "function") {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
    };
  }
  if (typeof HTMLDialogElement.prototype.close !== "function") {
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
    };
  }
}
