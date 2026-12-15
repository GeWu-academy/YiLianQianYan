import {expect,it} from "vitest";
import {parseWeather,weatherLabel,healthKey} from "./weatherData";
it("keeps freezing temperatures and missing rain probabilities distinct",()=>{
 const current={temperature_2m:0,time:"2026-12-15T16:00",weather_code:71};
 const daily={temperature_2m_min:[-4.5],temperature_2m_max:[2.1],precipitation_probability_max:[null]};
 expect(parseWeather({current,daily})).toMatchObject({temperature:0,low:-4,rain:null});
 expect(weatherLabel(current.weather_code)).toBe("雪");
 expect(()=>parseWeather({current,daily:{...daily,temperature_2m_max:[]}})).toThrow();
});
it("stores a different health log after midnight",()=>{
 expect(healthKey("2026-12-15")).not.toBe(healthKey("2026-12-16"));
});
