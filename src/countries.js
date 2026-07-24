const COUNTRY_DATA = [
  ["Afghanistan", "阿富汗", "亚洲"],
  ["Albania", "阿尔巴尼亚", "欧洲"],
  ["Algeria", "阿尔及利亚", "非洲"],
  ["Argentina", "阿根廷", "南美"],
  ["Australia", "澳大利亚", "亚洲"],
  ["Austria", "奥地利", "欧洲"],
  ["Azerbaijan", "阿塞拜疆", "独联体"],
  ["Belarus", "白俄罗斯", "独联体"],
  ["Belgium", "比利时", "欧洲"],
  ["Bosnia", "波斯尼亚和黑塞哥维那", "欧洲"],
  ["Bosnia and Herzegovina", "波斯尼亚和黑塞哥维那", "欧洲"],
  ["Brazil", "巴西", "南美"],
  ["Bulgaria", "保加利亚", "欧洲"],
  ["Canada", "加拿大", "北美"],
  ["Chile", "智利", "南美"],
  ["China", "中国", "亚洲"],
  ["Colombia", "哥伦比亚", "南美"],
  ["Croatia", "克罗地亚", "欧洲"],
  ["Czech Republic", "捷克", "欧洲"],
  ["Czechia", "捷克", "欧洲"],
  ["Denmark", "丹麦", "欧洲"],
  ["Ecuador", "厄瓜多尔", "南美"],
  ["Estonia", "爱沙尼亚", "欧洲"],
  ["Finland", "芬兰", "欧洲"],
  ["France", "法国", "欧洲"],
  ["Georgia", "格鲁吉亚", "欧洲"],
  ["Germany", "德国", "欧洲"],
  ["Greece", "希腊", "欧洲"],
  ["Guatemala", "危地马拉", "南美"],
  ["Hong Kong", "中国香港", "亚洲"],
  ["Hungary", "匈牙利", "欧洲"],
  ["Iceland", "冰岛", "欧洲"],
  ["India", "印度", "亚洲"],
  ["Indonesia", "印度尼西亚", "亚洲"],
  ["Iran", "伊朗", "亚洲"],
  ["Iraq", "伊拉克", "亚洲"],
  ["Ireland", "爱尔兰", "欧洲"],
  ["Israel", "以色列", "亚洲"],
  ["Italy", "意大利", "欧洲"],
  ["Japan", "日本", "亚洲"],
  ["Jordan", "约旦", "亚洲"],
  ["Kazakhstan", "哈萨克斯坦", "独联体"],
  ["Kosovo", "科索沃", "欧洲"],
  ["Kuwait", "科威特", "亚洲"],
  ["Kyrgyzstan", "吉尔吉斯斯坦", "独联体"],
  ["Latvia", "拉脱维亚", "欧洲"],
  ["Lebanon", "黎巴嫩", "亚洲"],
  ["Lithuania", "立陶宛", "欧洲"],
  ["Luxembourg", "卢森堡", "欧洲"],
  ["Malaysia", "马来西亚", "亚洲"],
  ["Malta", "马耳他", "欧洲"],
  ["Mexico", "墨西哥", "北美"],
  ["Moldova", "摩尔多瓦", "独联体"],
  ["Mongolia", "蒙古", "亚洲"],
  ["Montenegro", "黑山", "欧洲"],
  ["Netherlands", "荷兰", "欧洲"],
  ["New Zealand", "新西兰", "亚洲"],
  ["Non-representing", "无代表国家", null],
  ["North Macedonia", "北马其顿", "欧洲"],
  ["Norway", "挪威", "欧洲"],
  ["Pakistan", "巴基斯坦", "亚洲"],
  ["Palestine", "巴勒斯坦", "亚洲"],
  ["Peru", "秘鲁", "南美"],
  ["Philippines", "菲律宾", "亚洲"],
  ["Poland", "波兰", "欧洲"],
  ["Portugal", "葡萄牙", "欧洲"],
  ["Romania", "罗马尼亚", "欧洲"],
  ["Russia", "俄罗斯", "独联体"],
  ["Saudi Arabia", "沙特阿拉伯", "亚洲"],
  ["Serbia", "塞尔维亚", "欧洲"],
  ["Singapore", "新加坡", "亚洲"],
  ["Slovakia", "斯洛伐克", "欧洲"],
  ["Slovenia", "斯洛文尼亚", "欧洲"],
  ["South Africa", "南非", "非洲"],
  ["South Korea", "韩国", "亚洲"],
  ["Spain", "西班牙", "欧洲"],
  ["Sweden", "瑞典", "欧洲"],
  ["Switzerland", "瑞士", "欧洲"],
  ["Syria", "叙利亚", "亚洲"],
  ["Taiwan", "中国台湾", "亚洲"],
  ["Thailand", "泰国", "亚洲"],
  ["Tunisia", "突尼斯", "非洲"],
  ["Turkey", "土耳其", "亚洲"],
  ["Ukraine", "乌克兰", "欧洲"],
  ["United Arab Emirates", "阿拉伯联合酋长国", "亚洲"],
  ["United Kingdom", "英国", "欧洲"],
  ["United States", "美国", "北美"],
  ["Uruguay", "乌拉圭", "南美"],
  ["Uzbekistan", "乌兹别克斯坦", "独联体"],
  ["Venezuela", "委内瑞拉", "南美"],
  ["Vietnam", "越南", "亚洲"],
  ["xx", "未知", null]
];

export const COUNTRY_NAMES_ZH = Object.freeze(
  Object.fromEntries(COUNTRY_DATA.map(([english, chinese]) => [english, chinese]))
);

export const COUNTRY_REGIONS = Object.freeze(
  Object.fromEntries(
    COUNTRY_DATA.flatMap(([english, chinese, region]) =>
      region
        ? [
            [english, region],
            [chinese, region]
          ]
        : []
    )
  )
);

export const CHINESE_COUNTRY_NAMES = Object.freeze(
  new Set(COUNTRY_DATA.map(([, chinese]) => chinese))
);

export function translateCountry(country) {
  const value = String(country || "").trim();
  if (!value) return null;
  if (CHINESE_COUNTRY_NAMES.has(value)) return value;
  const translated = COUNTRY_NAMES_ZH[value];
  if (!translated) throw new Error(`未配置国家中文名: ${value}`);
  return translated;
}

export function countryRegion(country) {
  return COUNTRY_REGIONS[String(country || "").trim()] || null;
}
