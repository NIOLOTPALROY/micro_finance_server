import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { createHash, randomUUID } from 'crypto';
import { getTestApp } from '../utils/test/setup';
import { seedDatabase } from '../utils/test/db';
import { AuthUserRepository } from '../modules/auth/auth.repository';
import { pool } from '../shared/database/pool';

function getSessionCookie(response: { headers: Record<string, string | string[] | undefined> }): string {
  const cookie = response.headers['set-cookie'];
  if (Array.isArray(cookie)) {
    return cookie[0] ?? '';
  }
  return cookie ?? '';
}

describe('Auth Functionality', () => {
  let app: Awaited<ReturnType<typeof getTestApp>>;

  beforeAll(async () => {
    app = await getTestApp();
    await seedDatabase(); // Seed database with admin users before tests
  });

  it('documents mobile authentication endpoints and the session cookie in Swagger', () => {
    const specification = app.swagger();
    expect(specification.tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Mobile app authentication' }),
        expect.objectContaining({ name: 'Mobile loan agent' }),
      ]),
    );
    expect(JSON.stringify(specification)).toContain(
      '"sessionCookie":{"type":"apiKey","in":"cookie","name":"sessionId"',
    );
    expect(specification.paths?.['/api/auth/login']?.post?.tags).toContain(
      'Mobile app authentication',
    );
    expect(
      JSON.stringify(
        specification.paths?.['/api/auth/login']?.post?.responses?.[200],
      ),
    ).toContain('Set-Cookie');
    expect(specification.paths?.['/api/auth/me']?.get?.security).toContainEqual({
      sessionCookie: [],
    });
    expect(specification.paths?.['/api/auth/logout']?.post?.tags).toContain(
      'Mobile app authentication',
    );
    expect(specification.paths?.['/api/auth/member-activation/request']).toBeUndefined();
    expect(specification.paths?.['/api/auth/member-login/request']).toBeUndefined();
    expect(specification.paths?.['/api/auth/member-login/verify']).toBeUndefined();
    expect(specification.paths?.['/api/auth/agent/login']?.post?.summary)
      .toBe('Sign in an agent with employee ID, work email or mobile number and password');
  });

  it('should allow an admin to log in', async () => {
    const adminUsers = [
      { email: 'admin1@example.com', password: 'password123' },
      { email: 'admin2@example.com', password: 'password123' },
      { email: 'admin3@example.com', password: 'password123' },
      { email: 'admin4@example.com', password: 'password123' },
    ];

    for (const admin of adminUsers) {
      const res = await request(app.server).post('/api/auth/login').send(admin);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('message', 'Signed in successfully.');
      expect(res.body).toHaveProperty('user');
      expect(res.body.user).toHaveProperty('email', admin.email);
      expect(res.body.user).toHaveProperty('role', 'admin');
    }
  });

  it('should prevent login with invalid credentials', async () => {
    const res = await request(app.server)
      .post('/api/auth/login')
      .send({
        email: 'admin1@example.com',
        password: 'wrongpassword',
      });

    expect(res.status).toBe(401);
    expect(res.body).toHaveProperty('error', 'Invalid email or password.');
  });

  it('should prevent login for non-existent user', async () => {
    const res = await request(app.server)
      .post('/api/auth/login')
      .send({
        email: 'nonexistent@example.com',
        password: 'password123',
      });

    expect(res.status).toBe(401);
    expect(res.body).toHaveProperty('error', 'Invalid email or password.');
  });

  it('allows a registered member to log in with their registered mobile number and password', async () => {
    const mobile = '9000000000';
    const member = {
      id: '00000000-0000-4000-8000-000000000004',
      email: null,
      name: 'Member User',
      password_hash: createHash('sha256').update('member-password').digest('hex'),
      role: 'member' as const,
      member_status: 'approved',
      created_at: new Date(),
      updated_at: new Date(),
    };
    const findMemberByMobile = vi
      .spyOn(AuthUserRepository, 'findMemberByMobile')
      .mockResolvedValue(member);

    try {
      const response = await request(app.server)
        .post('/api/auth/login')
        .send({ identifier: mobile, password: 'member-password' });

      expect(findMemberByMobile).toHaveBeenCalledWith(mobile);
      expect(response.status).toBe(200);
      expect(response.body.user).toMatchObject({
        id: member.id,
        email: '',
        name: member.name,
        role: 'member',
        permissions: [],
      });
    } finally {
      findMemberByMobile.mockRestore();
    }
  });

  it('authenticates an Android member with the dedicated member mobile login', async () => {
    const mobile = '9000000000';
    const member = {
      id: '00000000-0000-4000-8000-000000000004',
      email: null,
      name: 'Android Member',
      password_hash: createHash('sha256').update('member-password').digest('hex'),
      role: 'member' as const,
      member_status: 'approved',
      created_at: new Date(),
      updated_at: new Date(),
    };
    const findMemberByMobile = vi
      .spyOn(AuthUserRepository, 'findMemberByMobile')
      .mockResolvedValue(member);

    try {
      const response = await request(app.server)
        .post('/api/auth/member/login')
        .send({ mobile, password: 'member-password' });

      expect(findMemberByMobile).toHaveBeenCalledWith(mobile);
      expect(response.status).toBe(200);
      expect(response.body.user).toMatchObject({
        role: 'member',
        name: member.name,
        permissions: [],
      });
    } finally {
      findMemberByMobile.mockRestore();
    }
  });

  it('authenticates an agent with their registered mobile number and password', async () => {
    const employee = {
      id: '00000000-0000-4000-8000-000000000008',
      email: 'agent@example.com',
      name: 'Field Agent',
      password_hash: createHash('sha256').update('password123').digest('hex'),
      role: 'employee' as const,
      employee_status: 'active',
      created_at: new Date(),
      updated_at: new Date(),
    };
    const findByMobile = vi
      .spyOn(AuthUserRepository, 'findEmployeeByMobile')
      .mockResolvedValue(employee);
    const findPermissions = vi
      .spyOn(AuthUserRepository, 'findEmployeePermissions')
      .mockResolvedValue(['personal_loans.read']);

    try {
      const response = await request(app.server)
        .post('/api/auth/agent/login')
        .send({ mobile: '9000000000', password: 'password123' });

      expect(findByMobile).toHaveBeenCalledWith('9000000000');
      expect(response.status).toBe(200);
      expect(response.body.user).toMatchObject({
        id: employee.id,
        role: 'employee',
        permissions: ['personal_loans.read'],
      });
      expect(response.headers['set-cookie']).toBeDefined();
    } finally {
      findByMobile.mockRestore();
      findPermissions.mockRestore();
    }
  });

  it('uses a reset password for an active employee across agent identifiers', async () => {
    const admin = await request(app.server).post('/api/auth/login')
      .send({ email: 'admin1@example.com', password: 'password123' }).expect(200);
    const email = `agent-${randomUUID()}@example.test`;
    const { rows: [agent] } = await pool.query(
      `INSERT INTO users (name, email, role, employee_status, password_hash)
       VALUES ('Test Agent', $1, 'employee', 'active', $2) RETURNING id`,
      [email, createHash('sha256').update('old-password').digest('hex')],
    );
    try {
      const { rows: [profile] } = await pool.query(
        `INSERT INTO employee_profiles (employee_id, first_name, mobile_number)
         VALUES ($1, 'Test', '9812312345') RETURNING employee_number`, [agent.id],
      );
      await pool.query(
        `INSERT INTO employee_permissions (employee_id, permission, granted_by)
         VALUES ($1, 'members.read', $2)`, [agent.id, admin.body.user.id],
      );
      const id = profile.employee_number;
      const reset = (password: string) => request(app.server).patch(`/api/employees/${agent.id}`)
        .set('Cookie', getSessionCookie(admin)).send({ password });
      const login = (identifier: string, password: string) => request(app.server)
        .post('/api/auth/agent/login').send({ identifier, password });

      for (const invalid of ['abc', 'abcdefg', '    ']) await reset(invalid).expect(400);
      await reset('A1b2').expect(200);
      await login(id, 'old-password').expect(401);
      for (const identifier of [id, id.toLowerCase(), email.toUpperCase(), '+91 98123 12345']) {
        const res = await login(identifier, 'A1b2').expect(200);
        expect(res.body.user).toMatchObject({ id: agent.id, role: 'employee', permissions: ['members.read'] });
        await request(app.server).get('/api/auth/me').set('Cookie', getSessionCookie(res)).expect(200);
      }
      await login('admin1@example.com', 'password123').expect(401);
      for (let i = 0; i < 5; i++) await login(id, 'wrong').expect(401);
      await login(email, 'A1b2').expect(401);
      await reset('bCd345').expect(200);
      await login(id, 'A1b2').expect(401);
      await login(id, 'bCd345').expect(200);
      await request(app.server).post('/api/auth/login').send({ identifier: id, password: 'bCd345' }).expect(200);
      await pool.query("UPDATE users SET employee_status = 'inactive' WHERE id = $1", [agent.id]);
      await login(id, 'bCd345').expect(401);
    } finally {
      await pool.query('DELETE FROM users WHERE id = $1', [agent.id]);
    }
  });

  it('looks up agent accounts by normalized employee mobile number', async () => {
    const employee = {
      id: '00000000-0000-4000-8000-000000000008',
      role: 'employee',
      employee_status: 'active',
    };
    const query = vi.spyOn(pool, 'query').mockResolvedValue({
      rows: [employee],
      rowCount: 1,
    } as never);

    try {
      const result = await AuthUserRepository.findEmployeeByMobile('+91 90000 00000');

      expect(result).toMatchObject(employee);
      expect(query.mock.calls[0]?.[0]).toContain("JOIN employee_profiles p");
      expect(query.mock.calls[0]?.[1]).toEqual(['9000000000']);
    } finally {
      query.mockRestore();
    }
  });

  it('should prevent an inactive member from logging in', async () => {
    const email = 'inactive-member@example.com';
    const findByEmail = vi
      .spyOn(AuthUserRepository, 'findByEmail')
      .mockResolvedValue({
        id: '00000000-0000-4000-8000-000000000003',
        email,
        name: 'Inactive Member',
        password_hash: createHash('sha256').update('password123').digest('hex'),
        role: 'member',
        member_status: 'inactive',
        created_at: new Date(),
        updated_at: new Date(),
      });

    try {
      const response = await request(app.server)
        .post('/api/auth/login')
        .send({ email, password: 'password123' });

      expect(findByEmail).toHaveBeenCalledWith(email);
      expect(response.status).toBe(401);
      expect(response.body).toHaveProperty('error', 'Invalid email or password.');
    } finally {
      findByEmail.mockRestore();
    }
  });

  it('should return current permissions for an active employee', async () => {
    const email = 'employee@example.com';
    const user = {
      id: '00000000-0000-4000-8000-000000000003',
      email,
      name: 'Employee User',
      password_hash: createHash('sha256').update('password123').digest('hex'),
      role: 'employee' as const,
      employee_status: 'active',
      created_at: new Date(),
      updated_at: new Date(),
    };
    const findByEmail = vi
      .spyOn(AuthUserRepository, 'findByEmail')
      .mockResolvedValue(user);
    const findById = vi
      .spyOn(AuthUserRepository, 'findById')
      .mockResolvedValue(user);
    const findPermissions = vi
      .spyOn(AuthUserRepository, 'findEmployeePermissions')
      .mockResolvedValue(['members.read', 'members.update']);

    try {
      const login = await request(app.server)
        .post('/api/auth/login')
        .send({ email, password: 'password123' });

      expect(login.status).toBe(200);
      expect(login.body.user.permissions).toEqual([
        'members.read',
        'members.update',
      ]);

      const me = await request(app.server)
        .get('/api/auth/me')
        .set('Cookie', getSessionCookie(login));
      expect(me.status).toBe(200);
      expect(me.body.user.permissions).toEqual([
        'members.read',
        'members.update',
      ]);
      expect(findPermissions).toHaveBeenCalledTimes(2);
    } finally {
      findByEmail.mockRestore();
      findById.mockRestore();
      findPermissions.mockRestore();
    }
  });

  it('should get current authenticated user', async () => {
    const admin = { email: 'admin1@example.com', password: 'password123' };

    const loginRes = await request(app.server).post('/api/auth/login').send(admin);
    const cookie = getSessionCookie(loginRes);

    expect(cookie).toMatch(/;\s*SameSite=Lax(?:;|$)/i);
    expect(cookie).not.toMatch(/;\s*Secure(?:;|$)/i);

    const meRes = await request(app.server)
      .get('/api/auth/me')
      .set('Cookie', cookie);

    expect(meRes.status).toBe(200);
    expect(meRes.body).toHaveProperty('user');
    expect(meRes.body.user).toHaveProperty('email', admin.email);
    expect(meRes.body.user).toHaveProperty('role', 'admin');
  });

  it('should logout an authenticated user', async () => {
    const admin = { email: 'admin1@example.com', password: 'password123' };

    const loginRes = await request(app.server).post('/api/auth/login').send(admin);
    const cookie = getSessionCookie(loginRes);

    const logoutRes = await request(app.server).post('/api/auth/logout').set('Cookie', cookie);

    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toHaveProperty('message', 'Logged out successfully');

    const meRes = await request(app.server)
      .get('/api/auth/me')
      .set('Cookie', cookie);

    expect(meRes.status).toBe(401);
    expect(meRes.body).toHaveProperty('error', 'Not authenticated');
  });
});