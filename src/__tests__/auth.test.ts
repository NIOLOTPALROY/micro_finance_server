import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { createHash } from 'crypto';
import { getTestApp } from '../utils/test/setup';
import { seedDatabase } from '../utils/test/db';
import { AuthUserRepository } from '../modules/auth/auth.repository';
import * as memberLoginOtpService from '../modules/auth/member-login-otp.service';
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
    expect(specification.paths?.['/api/auth/member-activation/request']?.post?.summary)
      .toBe('Request a member account activation code');
    expect(specification.paths?.['/api/auth/member-login/request']?.post?.summary)
      .toBe('Request a member sign-in code');
    expect(specification.paths?.['/api/auth/member-login/verify']?.post?.summary)
      .toBe('Sign in a member with WhatsApp OTP');
    expect(specification.paths?.['/api/auth/agent/login']?.post?.summary)
      .toBe('Sign in an agent with mobile number and password');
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
      expect(res.body).toHaveProperty('message', 'Logged in successfully');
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
    expect(res.body).toHaveProperty('error', 'Invalid email or password');
  });

  it('should prevent login for non-existent user', async () => {
    const res = await request(app.server)
      .post('/api/auth/login')
      .send({
        email: 'nonexistent@example.com',
        password: 'password123',
      });

    expect(res.status).toBe(401);
    expect(res.body).toHaveProperty('error', 'Invalid email or password');
  });

  it('allows an activated member to log in with their registered mobile number', async () => {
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

  it('requests a member sign-in code without revealing account eligibility', async () => {
    const requestOtp = vi
      .spyOn(memberLoginOtpService, 'requestMemberLoginOtp')
      .mockResolvedValue();

    try {
      const response = await request(app.server)
        .post('/api/auth/member-login/request')
        .send({ mobile: '9000000000' });

      expect(response.status).toBe(200);
      expect(response.body.message).toContain('If the member is eligible');
      expect(requestOtp).toHaveBeenCalledWith('9000000000');
    } finally {
      requestOtp.mockRestore();
    }
  });

  it('starts a member session after a valid WhatsApp sign-in code', async () => {
    const memberId = '00000000-0000-4000-8000-000000000004';
    const verifyOtp = vi
      .spyOn(memberLoginOtpService, 'verifyMemberLoginOtp')
      .mockResolvedValue(memberId);
    const findById = vi.spyOn(AuthUserRepository, 'findById').mockResolvedValue({
      id: memberId,
      email: null,
      name: 'Member User',
      password_hash: null,
      role: 'member',
      member_status: 'approved',
      created_at: new Date(),
      updated_at: new Date(),
    });

    try {
      const response = await request(app.server)
        .post('/api/auth/member-login/verify')
        .send({ mobile: '9000000000', code: '123456' });

      expect(verifyOtp).toHaveBeenCalledWith('9000000000', '123456');
      expect(response.status).toBe(200);
      expect(response.body.user).toMatchObject({
        id: memberId,
        name: 'Member User',
        role: 'member',
        permissions: [],
      });
      expect(response.headers['set-cookie']).toBeDefined();
    } finally {
      verifyOtp.mockRestore();
      findById.mockRestore();
    }
  });

  it('rejects an invalid member sign-in code', async () => {
    const verifyOtp = vi
      .spyOn(memberLoginOtpService, 'verifyMemberLoginOtp')
      .mockResolvedValue(null);

    try {
      const response = await request(app.server)
        .post('/api/auth/member-login/verify')
        .send({ mobile: '9000000000', code: '123456' });

      expect(response.status).toBe(401);
      expect(response.body.error).toBe('Invalid or expired sign-in code.');
    } finally {
      verifyOtp.mockRestore();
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

  it('reports missing OTP signing configuration without looking up a member', async () => {
    const originalSecret = process.env.MEMBER_OTP_SECRET;
    delete process.env.MEMBER_OTP_SECRET;
    try {
      const response = await request(app.server)
        .post('/api/auth/member-activation/request')
        .send({ mobile: '9000000000' });

      expect(response.status).toBe(503);
      expect(response.body.error).toContain('MEMBER_OTP_SECRET');
    } finally {
      if (originalSecret === undefined) delete process.env.MEMBER_OTP_SECRET;
      else process.env.MEMBER_OTP_SECRET = originalSecret;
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
      expect(response.body).toHaveProperty('error', 'Invalid email or password');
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