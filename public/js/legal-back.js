document.querySelectorAll("[data-legal-back]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (window.history.length > 1) {
      window.history.back();
    } else {
      window.location.href = "/";
    }
  });
});
