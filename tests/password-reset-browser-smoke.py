"""Browser coverage for password reset. Firebase calls are mocked; no real email is sent."""
import json
import os
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE_URL = os.environ.get("CUE_LOGIN_URL", "http://127.0.0.1:5173/")
BASE_ORIGIN = urlparse(BASE_URL).netloc
EMAIL = "reset-smoke@example.invalid"
GENERIC_SUCCESS = "If an account exists for this email, a reset link will be sent. Check your inbox and spam folder."

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        executable_path=os.environ.get("CUE_BROWSER_EXECUTABLE") or None,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage", "--no-proxy-server"],
    )
    page = browser.new_page(viewport={"width": 390, "height": 844})
    calls = []
    response_mode = {"value": "success"}
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))

    def mock_request(route):
        req = route.request
        parsed = urlparse(req.url)
        if parsed.netloc == BASE_ORIGIN:
            route.continue_()
            return
        if parsed.hostname == "identitytoolkit.googleapis.com":
            headers = {
                "access-control-allow-origin": "*",
                "access-control-allow-methods": "GET, POST, OPTIONS",
                "access-control-allow-headers": "*",
                "content-type": "application/json",
            }
            if req.method == "OPTIONS":
                route.fulfill(status=204, headers=headers)
                return
            if parsed.path.endswith("/accounts:sendOobCode") and req.method == "POST":
                data = json.loads(req.post_data or "{}")
                calls.append(data)
                mode = response_mode["value"]
                if mode == "success":
                    route.fulfill(status=200, headers=headers, body=json.dumps({"email": data["email"]}))
                else:
                    route.fulfill(status=400, headers=headers, body=json.dumps({
                        "error": {"code": 400, "message": mode, "errors": [{"message": mode}]}
                    }))
                return
            if parsed.path.endswith("/recaptchaConfig"):
                route.fulfill(status=200, headers=headers, body="{}")
                return
        # No live Firebase or other external requests are allowed in the test.
        route.abort()

    page.route("**/*", mock_request)
    page.goto(BASE_URL, wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="Forgot password?")).to_be_visible(timeout=20000)
    page.get_by_label("EMAIL", exact=True).fill("  " + EMAIL + "  ")
    page.get_by_role("button", name="Forgot password?").click()
    expect(page.get_by_role("heading", name="Reset your password")).to_be_visible()
    expect(page.get_by_label("EMAIL", exact=True)).to_have_value(EMAIL)
    expect(page.locator("input[type=password]")).to_have_count(0)
    assert len(calls) == 0
    page.get_by_label("EMAIL", exact=True).fill("invalid-email")
    page.get_by_role("button", name="Send reset link").click()
    assert len(calls) == 0, "Invalid address must not trigger a reset"
    page.get_by_label("EMAIL", exact=True).fill(EMAIL)
    page.get_by_role("button", name="Send reset link").click()
    expect(page.get_by_role("status")).to_have_text(GENERIC_SUCCESS, timeout=15000)
    assert len(calls) == 1
    assert calls[0]["requestType"] == "PASSWORD_RESET"
    assert calls[0]["email"] == EMAIL
    expect(page.get_by_role("button", name="Send reset link")).to_be_disabled()
    expect(page.get_by_role("button", name="Back to login")).to_be_enabled()

    for mode, role, message in [
        ("EMAIL_NOT_FOUND", "status", GENERIC_SUCCESS),
        ("TOO_MANY_ATTEMPTS_TRY_LATER", "alert", "Too many requests. Please wait a few minutes and try again."),
        ("INTERNAL_ERROR", "alert", "We couldn't request a reset link. Please try again shortly."),
    ]:
        response_mode["value"] = mode
        page.get_by_role("button", name="Back to login").click()
        expect(page.get_by_label("EMAIL", exact=True)).to_have_value(EMAIL)
        expect(page.locator("input[type=password]")).to_have_count(1)
        page.get_by_role("button", name="Forgot password?").click()
        page.get_by_role("button", name="Send reset link").click()
        expect(page.get_by_role(role)).to_have_text(message, timeout=15000)

    page.get_by_role("button", name="Back to login").click()
    page.get_by_role("button", name="Sign Up", exact=True).click()
    expect(page.get_by_role("button", name="Forgot password?")).to_have_count(0)
    assert len(calls) == 4
    assert not page_errors, page_errors
    print("PASS: reset form, validation, success, account privacy, rate limit, error handling, back to login, no real email")
    browser.close()
