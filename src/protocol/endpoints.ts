export interface GdutHosts {
  readonly authserverBase: string;
  readonly authserverHost: string;
  readonly authLogin: string;
  readonly authCheckCaptcha: string;
  readonly authUserConf: string;

  readonly jxfwBase: string;
  readonly jxfwHost: string;
  readonly jxfwHome: string;
  readonly jxfwSsoLogin: string;
  readonly jxfwDefaultReferer: string;
  readonly jxfwTermList: string;
  readonly jxfwScheduleAllKbList: string;
  readonly jxfwScheduleAllKbReferer: string;
  readonly jxfwScheduleDataList: string;
  readonly jxfwExamDataList: string;
  readonly jxfwScoreDataList: string;
  readonly jxfwClassScheduleGetKbRq: string;
  readonly jxfwClassScheduleAllKbList: string;
  readonly jxfwClassScheduleFind: string;
  readonly jxfwClassScheduleMain: string;
  readonly jxfwClassScheduleReferer: string;

  readonly jwcwxBase: string;
  readonly jwcwxHost: string;
  readonly jwcwxCasLogin: string;
  readonly jwcwxFreeRoomBuildings: string;
  readonly jwcwxFreeRoomUsedData: string;
  readonly jwcwxFreeRoomRoster: string;
}

export function createProductionHosts(): GdutHosts {
  const authserverHost = "authserver.gdut.edu.cn";
  const authserverBase = `https://${authserverHost}`;
  const jxfwHost = "jxfw.gdut.edu.cn";
  const jxfwBase = `https://${jxfwHost}`;
  const jwcwxHost = "jwcwx.gdut.edu.cn";
  const jwcwxBase = `https://${jwcwxHost}`;

  return {
    authserverBase,
    authserverHost,
    authLogin: `${authserverBase}/authserver/login`,
    authCheckCaptcha: `${authserverBase}/authserver/checkNeedCaptcha.htl`,
    authUserConf: `${authserverBase}/personalInfo/common/getUserConf`,

    jxfwBase,
    jxfwHost,
    jxfwHome: `${jxfwBase}/`,
    jxfwSsoLogin: `${jxfwBase}/new/ssoLogin`,
    jxfwDefaultReferer: `${jxfwBase}/`,
    jxfwTermList: `${jxfwBase}/xsksap!ksapList.action`,
    jxfwScheduleAllKbList: `${jxfwBase}/xsgrkbcx!xsAllKbList.action`,
    jxfwScheduleAllKbReferer: `${jxfwBase}/xsgrkbcx!getXsgrbkList.action`,
    jxfwScheduleDataList: `${jxfwBase}/xsgrkbcx!getDataList.action`,
    jxfwExamDataList: `${jxfwBase}/xsksap!getDataList.action`,
    jxfwScoreDataList: `${jxfwBase}/xskccjxx!getDataList.action`,
    jxfwClassScheduleGetKbRq: `${jxfwBase}/xsbjkbcx!getKbRq.action`,
    jxfwClassScheduleAllKbList: `${jxfwBase}/xsbjkbcx!xsAllKbList.action`,
    jxfwClassScheduleFind: `${jxfwBase}/xsbjkbcx!getFind.action`,
    jxfwClassScheduleMain: `${jxfwBase}/xsbjkbcx!xsbjkbMain.action`,
    jxfwClassScheduleReferer: `${jxfwBase}/xsbjkbcx!xsbjkbMain.action`,

    jwcwxBase,
    jwcwxHost,
    jwcwxCasLogin: `${jwcwxBase}/login/cas`,
    jwcwxFreeRoomBuildings: `${jwcwxBase}/free-class-room/buildingData`,
    jwcwxFreeRoomUsedData: `${jwcwxBase}/free-class-room/classroomUsedData`,
    jwcwxFreeRoomRoster: `${jwcwxBase}/free-class-room/classroom`,
  };
}

export const PRODUCTION_HOSTS: GdutHosts = createProductionHosts();

export function createTestHosts(baseUrl: string): GdutHosts {
  const trimmed = baseUrl.replace(/\/+$/, "");
  const u = new URL(trimmed);
  const host = u.hostname;

  return {
    authserverBase: trimmed,
    authserverHost: host,
    authLogin: `${trimmed}/authserver/login`,
    authCheckCaptcha: `${trimmed}/authserver/checkNeedCaptcha.htl`,
    authUserConf: `${trimmed}/personalInfo/common/getUserConf`,

    jxfwBase: trimmed,
    jxfwHost: host,
    jxfwHome: `${trimmed}/`,
    jxfwSsoLogin: `${trimmed}/new/ssoLogin`,
    jxfwDefaultReferer: `${trimmed}/`,
    jxfwTermList: `${trimmed}/xsksap!ksapList.action`,
    jxfwScheduleAllKbList: `${trimmed}/xsgrkbcx!xsAllKbList.action`,
    jxfwScheduleAllKbReferer: `${trimmed}/xsgrkbcx!getXsgrbkList.action`,
    jxfwScheduleDataList: `${trimmed}/xsgrkbcx!getDataList.action`,
    jxfwExamDataList: `${trimmed}/xsksap!getDataList.action`,
    jxfwScoreDataList: `${trimmed}/xskccjxx!getDataList.action`,
    jxfwClassScheduleGetKbRq: `${trimmed}/xsbjkbcx!getKbRq.action`,
    jxfwClassScheduleAllKbList: `${trimmed}/xsbjkbcx!xsAllKbList.action`,
    jxfwClassScheduleFind: `${trimmed}/xsbjkbcx!getFind.action`,
    jxfwClassScheduleMain: `${trimmed}/xsbjkbcx!xsbjkbMain.action`,
    jxfwClassScheduleReferer: `${trimmed}/xsbjkbcx!xsbjkbMain.action`,

    jwcwxBase: trimmed,
    jwcwxHost: host,
    jwcwxCasLogin: `${trimmed}/login/cas`,
    jwcwxFreeRoomBuildings: `${trimmed}/free-class-room/buildingData`,
    jwcwxFreeRoomUsedData: `${trimmed}/free-class-room/classroomUsedData`,
    jwcwxFreeRoomRoster: `${trimmed}/free-class-room/classroom`,
  };
}
