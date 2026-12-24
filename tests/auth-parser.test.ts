import { describe, expect, it } from "vitest";
import { extractInlineVar, extractLoginError, parseLoginPage } from "../src/protocol/auth.js";

const SAMPLE_HTML = `
<html>
<body>
  <form id="dynamicForm" action="/authserver/login">
    <input type="hidden" name="cllt" value="dynamicLogin">
    <input type="hidden" id="encryptSalt" value="WRONGSALT0000000">
  </form>
  <form class="loginFromClass" method="post" id="pwdFromId" action="/authserver/login">
    <input type="text" id="username" name="username" value="">
    <input type="password" id="password" name="passwordText" value="">
    <input type="hidden" id="saltPassword" name="password" value="">
    <input type="hidden" id="_eventId" name="_eventId" value="submit">
    <input type="hidden" id="cllt" name="cllt" value="userNameLogin">
    <input type="hidden" id="dllt" name="dllt" value="generalLogin">
    <input type="hidden" id="lt" name="lt" value="">
    <input type="hidden" id="pwdEncryptSalt" value="xaOfScaw6epvgypH">
    <input type="hidden" id="execution" name="execution" value="exec-123">
  </form>
  <script>
    var service = ["https:\\/\\/jxfw.gdut.edu.cn\\/new\\/ssoLogin"];
    var captchaSwitch = "2";
    var _badCredentialsCount="5";
  </script>
</body>
</html>
`;

describe("auth login page parser", () => {
  it("scopes strictly to #pwdFromId and keeps empty-name salt field", () => {
    const form = parseLoginPage(SAMPLE_HTML, "https://authserver.gdut.edu.cn/authserver/login");
    expect(form.salt).toBe("xaOfScaw6epvgypH");
    expect(form.execution).toBe("exec-123");
    expect(form.hiddenFields.some((f) => f.name === "" && f.value === "xaOfScaw6epvgypH")).toBe(true);
    expect(form.hiddenFields.some((f) => f.name === "passwordText")).toBe(false);
    expect(form.hiddenFields.find((f) => f.name === "cllt")?.value).toBe("userNameLogin");
    expect(form.service).toBe("https://jxfw.gdut.edu.cn/new/ssoLogin");
    expect(form.captchaSwitch).toBe("2");
    expect(form.badCredentialsCount).toBe(5);
    expect(form.submitUrl()).toBe(
      "https://authserver.gdut.edu.cn/authserver/login?service=https%3A%2F%2Fjxfw.gdut.edu.cn%2Fnew%2FssoLogin",
    );
  });

  it("extracts inline var null and error banner text", () => {
    expect(extractInlineVar("var service = null;", "service")).toBeNull();
    const errHtml = SAMPLE_HTML.replace(
      "</body>",
      `<div id="formErrorTip"><span id="showErrorTip" class="form-error">您提供的用户名或者密码有误</span></div></body>`,
    );
    expect(extractLoginError(errHtml)).toBe("您提供的用户名或者密码有误");
  });
});
