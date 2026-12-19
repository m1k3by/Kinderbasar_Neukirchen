import { NextResponse, NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { requireAdmin } from '../../../lib/apiAuth';
import { normalizeEmail } from '../../../lib/auth';
import { employeeStatusData } from '../../../lib/employeeRole';
import { getClientIp } from '../../../lib/clientIp';

export async function PUT(request: NextRequest) {
  const authResult = await requireAdmin();
  if (authResult.response) return authResult.response;

  const ip = getClientIp(request);
  
  try {
    const body = await request.json();
    const { sellerId, isEmployee } = body;
    // Trimmen vor den Pflichtfeld-Prüfungen, sonst gilt " " als ausgefüllt.
    const email = normalizeEmail(body.email);
    const firstName = String(body.firstName ?? '').trim();
    const lastName = String(body.lastName ?? '').trim();

    console.log('[EDIT-USER] Attempt:', {
      sellerId,
      email: email ? email.substring(0, 3) + '***' : 'undefined',
      firstName: firstName ? firstName.substring(0, 1) + '***' : 'undefined',
      lastName: lastName ? lastName.substring(0, 1) + '***' : 'undefined',
      isEmployee: !!isEmployee,
      ip,
      timestamp: new Date().toISOString()
    });

    if (!sellerId) {
      console.log('[EDIT-USER] Failed: Missing sellerId', { ip });
      return NextResponse.json(
        { error: 'Verkäufer-ID ist erforderlich' },
        { status: 400 }
      );
    }

    if (!email || !firstName || !lastName) {
      console.log('[EDIT-USER] Failed: Missing fields', {
        sellerId,
        hasEmail: !!email,
        hasFirstName: !!firstName,
        hasLastName: !!lastName,
        ip
      });
      return NextResponse.json(
        { error: 'Fehlende Pflichtfelder: email, firstName, lastName' },
        { status: 400 }
      );
    }

    // Required, not defaulted: !!undefined would demote an employee and drop isOrga.
    if (typeof isEmployee !== 'boolean') {
      console.log('[EDIT-USER] Failed: isEmployee is not a boolean', { sellerId, ip });
      return NextResponse.json(
        { error: 'isEmployee muss true oder false sein' },
        { status: 400 }
      );
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      console.log('[EDIT-USER] Failed: Invalid email format', { sellerId, email: email?.substring(0, 3) + '***', ip });
      return NextResponse.json(
        { error: 'Ungültige E-Mail Adresse' },
        { status: 400 }
      );
    }

    // Check if seller exists
    const existingSeller = await prisma.seller.findUnique({
      where: { sellerId: parseInt(sellerId, 10) }
    });

    if (!existingSeller) {
      console.log('[EDIT-USER] Failed: Seller not found', { sellerId, ip });
      return NextResponse.json(
        { error: 'Benutzer nicht gefunden' },
        { status: 404 }
      );
    }

    // Check if email is already taken by another user
    const emailTaken = await prisma.seller.findFirst({
      where: {
        email,
        sellerId: { not: parseInt(sellerId, 10) }
      }
    });

    if (emailTaken) {
      console.log('[EDIT-USER] Failed: Email already exists', {
        sellerId,
        email: email?.substring(0, 3) + '***',
        existingSellerId: emailTaken.sellerId,
        ip
      });
      return NextResponse.json(
        { error: 'Diese E-Mail Adresse wird bereits von einem anderen Benutzer verwendet' },
        { status: 400 }
      );
    }

    // Update the seller
    const updatedSeller = await prisma.seller.update({
      where: { sellerId: parseInt(sellerId, 10) },
      data: {
        email,
        firstName,
        lastName,
        // Zurückstufen nimmt das Orga-Kennzeichen mit – siehe app/lib/employeeRole.ts.
        ...employeeStatusData(!!isEmployee),
      }
    });

    console.log('[EDIT-USER] Success:', {
      sellerId: updatedSeller.sellerId,
      email: email?.substring(0, 3) + '***',
      isEmployee: updatedSeller.isEmployee,
      ip
    });

    return NextResponse.json({
      success: true,
      message: 'Benutzer erfolgreich aktualisiert',
      seller: {
        sellerId: updatedSeller.sellerId,
        email: updatedSeller.email,
        firstName: updatedSeller.firstName,
        lastName: updatedSeller.lastName,
        isEmployee: updatedSeller.isEmployee
      }
    });

  } catch (error) {
    console.error('PUT /api/admin/edit-user error:', error, { ip });

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json(
        { error: 'Diese E-Mail Adresse wird bereits verwendet' },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { error: 'Fehler beim Bearbeiten des Benutzers' },
      { status: 500 }
    );
  }
}
