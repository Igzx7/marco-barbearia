const loginForm = document.querySelector("#login-form");
const loginProfessional = document.querySelector("#login-professional");
const loginPassword = document.querySelector("#login-password");
const loginError = document.querySelector("#login-error");

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";

  try {
    const response = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        professional: loginProfessional.value,
        password: loginPassword.value
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Não foi possível entrar.");
    window.location.href = "admin-dashboard.html";
  } catch (error) {
    loginError.textContent = error.message;
  }
});
