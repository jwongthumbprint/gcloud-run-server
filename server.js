// to consider:
//
// should we check if userinteropid (username?) is unique to four51
// and if not, warn that username already exists, and disaable submit btn
// bc if userinteropid already exists, the other things like groups and names are silently overwritten
//
// what if email was submittable but a typo, not what the user actually wanted? ig they just make a new acct
//
// rate limiting? and other adversiral scenarios

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// remember, do not hardcode or commit secrets here, in case the source code gets published
// instead, configure as an env var in the deployment environment, e.g. github actions settings

const PORT = Number(process.env.PORT) || 4000;
const USER_URL =
  process.env.FOUR51_USER_URL
const SHARED_SECRET = process.env.FOUR51_SHARED_SECRET
const MAX_BODY_BYTES = 100_000;

if (!USER_URL || !SHARED_SECRET) {
  console.error('FOUR51_USER_URL and FOUR51_SHARED_SECRET must be set.');
  process.exit(1);
}

const index = fs.readFileSync(path.join(__dirname, 'index.html'));

const xml = (value) =>
  String(value ?? '').replace(/[<>&'"]/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char]);

const json = (res, status, data) =>
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) {
      const error = new Error('Request body too large.');
      error.status = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    const error = new Error('Request body must be valid JSON.');
    error.status = 400;
    throw error;
  }
}

async function postSoap(action, soap) {
  const upstream = await fetch(USER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: `"http://four51.com/services/user/${action}"`,
    },
    body: soap,
  });
  return { ok: upstream.ok, status: upstream.status, body: await upstream.text() };
}

async function createUser(req, res) {
  let user;
  try {
    user = await readBody(req);
  } catch (error) {
    return json(res, error.status || 400, { ok: false, error: error.message });
  }

  if (['firstName', 'lastName', 'email', 'password', 'companyInteropID'].some((field) => !String(user[field] ?? '').trim())) {
    return json(res, 400, { ok: false, error: 'First name, last name, email, password and company are required.' });
  }

  const companyInteropID = String(user.companyInteropID).trim();
  const groupInteropID = String(user.groupInteropID ?? '').trim();
  const email = xml(user.email.trim());
  const saveSoap = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <Save xmlns="http://four51.com/services/user">
      <Users>
        <UserProperties>
          <UserInteropID>${email}</UserInteropID>
          <CompanyInteropID>${xml(companyInteropID)}</CompanyInteropID>
          <UserName>${email}</UserName>
          <FirstName>${xml(user.firstName.trim())}</FirstName>
          <LastName>${xml(user.lastName.trim())}</LastName>
          <Email>${email}</Email>
          <Password>${xml(user.password)}</Password>
          <Active>true</Active>
          <TermsAccepted>true</TermsAccepted>
        </UserProperties>
      </Users>
      <SharedSecret>${xml(SHARED_SECRET)}</SharedSecret>
    </Save>
  </soap:Body>
</soap:Envelope>`;

  try {
    const save = await postSoap('Save', saveSoap);
    const result = { ok: save.ok, save, rawResponse: save.body };

    if (save.ok && groupInteropID) {
      const assignSoap = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <AssignToGroup xmlns="http://four51.com/services/user">
      <UserInteropID>${email}</UserInteropID>
      <GroupInteropID>${xml(groupInteropID)}</GroupInteropID>
      <SharedSecret>${xml(SHARED_SECRET)}</SharedSecret>
    </AssignToGroup>
  </soap:Body>
</soap:Envelope>`;
      const assign = await postSoap('AssignToGroup', assignSoap);
      result.assign = assign;
      result.ok = save.ok && assign.ok;
      result.rawResponse = `=== Save (HTTP ${save.status}) ===\n${save.body}\n\n=== AssignToGroup (HTTP ${assign.status}) ===\n${assign.body}`;
    }

    json(res, 200, result);
  } catch (error) {
    json(res, 502, { ok: false, error: `Could not reach Four51: ${error.message}` });
  }
}

http
  .createServer((req, res) => {
    const pathname = req.url.split('?')[0];

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(index);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/create-user') {
      createUser(req, res);
      return;
    }

    json(res, 404, { ok: false, error: 'Not found.' });
  })
  .listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`));
