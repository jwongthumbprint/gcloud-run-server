// Cloud Run function entry point.
// The function editor only gives us index.js and package.json, so the page from
// index.html is embedded below. Keep INDEX_HTML in sync if index.html changes.
//
// Set these as environment variables on the function (never hardcode them):
//   FOUR51_USER_URL - contains secret company key
//   FOUR51_SHARED_SECRET - another secret company key
//   todo: COMPANY_ID_SALT - helps prevent cross-company calls
// And set the function entry point to: createUser

// to consider:
//
// - note that groups must have interopids set, else the soap api will not work
//
// - should we check if userinteropid (username?) is unique to four51
// and if not, warn that username already exists, and disaable submit btn
// bc if userinteropid already exists, the other things like groups and names are silently overwritten
// i think adversaries could change user settings if they guess user interopid
//
// - what if email was submittable but a typo, not what the user actually wanted? ig they just make a new acct
//
// - rate limiting? 
//
// - other adversarial scenarios?
//
// - frontend needs to handle these potential four51 error responses:
//    - `<soap:Body><soap:Fault><faultstring>Server was unable to process request. ---&gt; group: MollyMaid is not found</faultstring><soap:Body><soap:Fault>`
//
//    - `<soap:Body><soap:Fault><faultcode>soap:Server</faultcode><faultstring>Server was unable to process request. ---&gt; jwong+21@thumbprint.com already belongs to MollyMaid</faultstring><detail /></soap:Fault></soap:Body>`
//
//    - `<soap:Body><SaveResponse xmlns=\"http://four51.com/services/user\"><SaveResult><ErrorReport><InteropID>jwong@thumbprint.com</InteropID><ErrorMessage>Username Exists</ErrorMessage></ErrorReport></SaveResult></SaveResponse></soap:Body>`
//
// and rarely `DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Error</title></head><body><pre>Bad Request</pre></body></html>` is json is malformed

import { http } from '@google-cloud/functions-framework';

const MAX_BODY_BYTES = 100_000;

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Create an account</title>
  <style>
    body { max-width: 32rem; margin: 2rem auto; padding: 0 1rem; font-family: system-ui, sans-serif; line-height: 1.5; }
    form { display: grid; gap: 1rem; }
    label { display: block; font-weight: 600; }
    input, select { width: 100%; padding: .5rem; font: inherit; }
    button { justify-self: start; padding: .6rem 1rem; font: inherit; cursor: pointer; }
    .error { color: #b42318; }
    .success { color: #067647; }
    pre { padding: .75rem; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: .8rem; }
    [hidden] { display: none; }
  </style>
</head>
<body>
  <h1>Create an account</h1>

  <form id="form">
    <label>First name <input name="firstName" required autocomplete="given-name"></label>
    <label>Last name <input name="lastName" required autocomplete="family-name"></label>
    <label>Username <input name="username" required autocomplete="username"></label>
    <label>Email <input name="email" type="email" required autocomplete="email"></label>
    <label>Password <input name="password" type="password" required autocomplete="new-password"></label>
    <label>Confirm password <input name="confirmPassword" type="password" required autocomplete="new-password"></label>
    <input type="hidden" name="companyInteropID" value="thumbprint_sandbox">
    <label>Group (optional)
      <select name="groupInteropID">
        <option value="">No group</option>
        <option value="JAdmin">JAdmin</option>
        <option value="JManger">JManger</option>
        <option value="DAdmin">DAdmin</option>
        <option value="DManager">DManager</option>
      </select>
    </label>
    <button type="submit">Create account</button>
  </form>

  <p id="status"></p>
  <h2 id="detail-heading" hidden>Raw Four51 response</h2>
  <pre id="detail" hidden></pre>

  <script>
    const form = document.getElementById('form');
    const status = document.getElementById('status');
    const detailHeading = document.getElementById('detail-heading');
    const detail = document.getElementById('detail');

    function soapFault(raw) {
      if (!raw) return '';
      const doc = new DOMParser().parseFromString(raw, 'text/xml');
      if (doc.querySelector('parsererror')) return 'Four51 returned a response that could not be parsed.';
      if (!doc.getElementsByTagNameNS('*', 'Fault').length) return '';
      const message = doc.getElementsByTagNameNS('*', 'faultstring')[0]?.textContent.trim();
      return message || 'Four51 returned an unspecified SOAP error.';
    }

    form.addEventListener('input', () => {
      form.confirmPassword.setCustomValidity(
        form.password.value === form.confirmPassword.value ? '' : 'Passwords do not match.'
      );
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      detail.hidden = true;
      detailHeading.hidden = true;
      status.className = '';
      status.textContent = 'Sending to Four51…';

      try {
        const response = await fetch('/api/create-user', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        const data = await response.json();
        const raw = data.rawResponse || data.body || '';
        const failures = [];
        if (data.error) failures.push(data.error);

        for (const [label, result] of [['Save', data.save], ['Assign to group', data.assign]]) {
          const fault = soapFault(result?.body);
          if (fault) failures.push(\`\${label}: \${fault}\`);
        }

        status.className = failures.length || !data.ok ? 'error' : 'success';
        if (failures.length) {
          status.textContent = failures.join(' ');
        } else if (!data.ok) {
          const saveStatus = data.save?.status ?? data.status;
          status.textContent = data.assign
            ? \`Four51 request failed (Save HTTP \${saveStatus}, Assign to group HTTP \${data.assign.status}).\`
            : \`Four51 returned HTTP \${saveStatus ?? 'unknown'}.\`;
        } else if (data.assign) {
          status.textContent = \`User created and assigned to group (Save HTTP \${data.save.status}, Assign to group HTTP \${data.assign.status}).\`;
        } else {
          status.textContent = \`User created (Four51 HTTP \${data.save?.status ?? data.status}).\`;
        }
        if (raw) {
          detail.textContent = raw;
          detail.hidden = false;
          detailHeading.hidden = false;
        }
      } catch (error) {
        status.className = 'error';
        status.textContent = \`Request failed: \${error.message}\`;
      } finally {
        button.disabled = false;
      }
    });
  </script>
</body>
</html>
`;

const xml = (value) =>
  String(value ?? '').replace(/[<>&'"]/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char]);

const httpError = (status, message) => Object.assign(new Error(message), { status });

const json = (res, status, data) => res.status(status).json(data);

function setCorsHeaders(req, res) {
  // const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';
  res.set('Access-Control-Allow-Origin', allowedOrigin);
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Max-Age', '3600');
//   if (allowedOrigin !== '*') {
//     res.set('Vary', 'Origin');
//   }
  res.set('Vary', 'Origin');
}

function getConfig() {
  const userUrl = process.env.FOUR51_USER_URL;
  // const salt = process.env.COMPANY_ID_SALT;
  const sharedSecret = process.env.FOUR51_SHARED_SECRET;
  if (!userUrl || !sharedSecret) {
    throw httpError(500, 'FOUR51_USER_URL and FOUR51_SHARED_SECRET must be set as environment variables.');
  }
  // return { userUrl, sharedSecret, salt };
  return { userUrl, sharedSecret };
}

async function readBody(req) {
  // The Functions Framework (Express) may have already parsed the JSON body.
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }

  let raw = typeof req.body === 'string' ? req.body : '';
  if (!raw) {
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        throw httpError(413, 'Request body too large.');
      }
    }
  }

  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw httpError(400, 'Request body must be valid JSON.');
  }
}

async function postSoap(userUrl, action, soap) {
  const upstream = await fetch(userUrl, {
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

  // if (['firstName', 'lastName', 'email', 'password', 'companyInteropID'].some((field) => !String(user[field] ?? '').trim())) {
  if (['firstName', 'lastName', 'email', 'password',].some((field) => !String(user[field] ?? '').trim())) {
    // return json(res, 400, { ok: false, error: 'First name, last name, email, password and company are required.' });
    return json(res, 400, { ok: false, error: 'First name, last name, email, and password are required.' });
  }

  let config;
  try {
    config = getConfig();
  } catch (error) {
    return json(res, error.status || 500, { ok: false, error: error.message });
  }

  // const companyInteropID = String(user.companyInteropID).trim();
  const companyInteropID = 'Neighborly+'; // hardcoded for now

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
      <SharedSecret>${xml(config.sharedSecret)}</SharedSecret>
    </Save>
  </soap:Body>
</soap:Envelope>`;

  try {
    const save = await postSoap(config.userUrl, 'Save', saveSoap);
    const result = { ok: save.ok, save, rawResponse: save.body };

    if (save.ok && groupInteropID) {
      const assignSoap = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <AssignToGroup xmlns="http://four51.com/services/user">
      <UserInteropID>${email}</UserInteropID>
      <GroupInteropID>${xml(groupInteropID)}</GroupInteropID>
      <SharedSecret>${xml(config.sharedSecret)}</SharedSecret>
    </AssignToGroup>
  </soap:Body>
</soap:Envelope>`;
      const assign = await postSoap(config.userUrl, 'AssignToGroup', assignSoap);
      result.assign = assign;
      result.ok = save.ok && assign.ok;
      result.rawResponse = `=== Save (HTTP ${save.status}) ===\n${save.body}\n\n=== AssignToGroup (HTTP ${assign.status}) ===\n${assign.body}`;
    }

    json(res, 200, result);
  } catch (error) {
    json(res, 502, { ok: false, error: `Could not reach Four51: ${error.message}` });
  }
}

http('createUser', async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    const pathname = req.path || (req.url || '/').split('?')[0];

    if (req.method === 'GET' && pathname === '/') {
      // this should be a headless api; no need to ever return html except for testing
      //
      // res.set('Content-Type', 'text/html; charset=utf-8').send(INDEX_HTML);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/create-user') {
      await createUser(req, res);
      return;
    }

    json(res, 404, { ok: false, error: 'Not found.' });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      json(res, error.status || 500, { ok: false, error: error.message });
    }
  }
});
