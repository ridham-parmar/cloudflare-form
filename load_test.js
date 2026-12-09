import http from "k6/http";
import { check, sleep } from "k6";

// Adjust these options
export const options = {
  stages: [
    { duration: "30s", target: 50 }, // ramp up to 50 VUs
    { duration: "1m", target: 50 },  // stay at 50 VUs
    { duration: "30s", target: 0 },  // ramp down
  ],
  thresholds: {
    http_req_duration: ["p(95)<500"], // 95% of requests should be < 500ms
  },
};

export default function () {
  const url = "https://7c94a0ad.cloudflare-form-sdt.pages.dev/send-email";

  const payload = JSON.stringify({
    name: "ridham parmar",
    email: "ridham.parmar@improwised.com",
    subject: "test load",
    message: "load testing",
  });

  const params = {
    headers: {
      "Content-Type": "application/json",
      "Accept": "*/*"
    },
  };

  let res = http.post(url, payload, params);

  check(res, {
    "status is 200": (r) => r.status === 200,
    "no errors": (r) => r.body.indexOf("error") === -1,
  });

  sleep(1); // wait 1 second between requests
}
