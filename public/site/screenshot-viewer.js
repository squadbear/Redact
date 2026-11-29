const viewer = document.querySelector("#screenshot-viewer");

if (typeof viewer?.showModal === "function") {
  const enlarged = viewer.querySelector("img");
  let opener;
  let pressedOutside = false;

  for (const button of document.querySelectorAll(".guide-screenshot")) {
    button.addEventListener("click", () => {
      const thumbnail = button.querySelector("img");
      enlarged.src = thumbnail.currentSrc || thumbnail.src;
      enlarged.alt = thumbnail.alt;
      opener = button;
      viewer.showModal();
    });
    button.disabled = false;
  }

  viewer.addEventListener("pointerdown", (event) => {
    pressedOutside = event.target === viewer;
  });
  viewer.addEventListener("click", (event) => {
    if (pressedOutside && event.target === viewer) viewer.close();
  });
  viewer.addEventListener("close", () => {
    opener?.focus({ preventScroll: true });
  });
}
