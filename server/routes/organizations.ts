// Organization lookup, switching, creation and settings.
import type { Express } from 'express';
import { and, eq } from 'drizzle-orm';
import { users } from '@shared/schema';
import { db } from '../db';
import { isAuthenticated } from '../replitAuth';

export function registerOrganizationRoutes(app: Express): void {
  // **Organization Management Endpoints**

  // Get all organizations for the current user
  app.get('/api/organizations', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;

      // Import organizations tables
      const { organizations, organizationMemberships } = await import('@shared/schema');

      // Get all organizations where the user is a member
      const userOrganizations = await db
        .select({
          id: organizations.id,
          name: organizations.name,
          industry: organizations.industry,
          isSubscribed: organizations.isSubscribed,
          subscriptionTier: organizations.subscriptionTier,
          role: organizationMemberships.role,
          accountType: organizationMemberships.accountType,
          isBillingContact: organizationMemberships.isBillingContact,
          status: organizationMemberships.status,
          createdAt: organizations.createdAt,
        })
        .from(organizationMemberships)
        .innerJoin(organizations, eq(organizationMemberships.organizationId, organizations.id))
        .where(and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'active')
        ));

      res.json({
        success: true,
        organizations: userOrganizations
      });
    } catch (error) {
      console.error("Error fetching organizations:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch organizations"
      });
    }
  });

  // Get current organization for the user
  app.get('/api/organizations/current', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;

      // Get user's current organization ID
      const [user] = await db
        .select({ currentOrganizationId: users.currentOrganizationId })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!user || !user.currentOrganizationId) {
        return res.json({
          success: true,
          currentOrganization: null
        });
      }

      // Import organizations tables
      const { organizations, organizationMemberships } = await import('@shared/schema');

      // Get the current organization details
      const [currentOrg] = await db
        .select({
          id: organizations.id,
          name: organizations.name,
          industry: organizations.industry,
          isSubscribed: organizations.isSubscribed,
          subscriptionTier: organizations.subscriptionTier,
          role: organizationMemberships.role,
          accountType: organizationMemberships.accountType,
          isBillingContact: organizationMemberships.isBillingContact,
        })
        .from(organizations)
        .leftJoin(
          organizationMemberships,
          and(
            eq(organizationMemberships.organizationId, organizations.id),
            eq(organizationMemberships.userId, userId)
          )
        )
        .where(eq(organizations.id, user.currentOrganizationId))
        .limit(1);

      res.json({
        success: true,
        currentOrganization: currentOrg || null
      });
    } catch (error) {
      console.error("Error fetching current organization:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch current organization"
      });
    }
  });

  // Switch to a different organization
  app.post('/api/organizations/switch', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { organizationId } = req.body;

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: "Organization ID is required"
        });
      }

      // Import organizations tables
      const { organizations, organizationMemberships } = await import('@shared/schema');

      // Verify user is a member of this organization
      const [membership] = await db
        .select()
        .from(organizationMemberships)
        .where(and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.status, 'active')
        ))
        .limit(1);

      if (!membership) {
        return res.status(403).json({
          success: false,
          message: "You are not a member of this organization"
        });
      }

      // Update user's current organization
      await db
        .update(users)
        .set({
          currentOrganizationId: organizationId,
          updatedAt: new Date()
        })
        .where(eq(users.id, userId));

      res.json({
        success: true,
        message: "Successfully switched organizations"
      });
    } catch (error) {
      console.error("Error switching organization:", error);
      res.status(500).json({
        success: false,
        message: "Failed to switch organization"
      });
    }
  });

  // Create a new organization
  app.post('/api/organizations', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { name, industry, billingEmail } = req.body;

      if (!name) {
        return res.status(400).json({
          success: false,
          message: "Organization name is required"
        });
      }

      // Import organizations tables
      const { organizations, organizationMemberships, insertOrganizationSchema } = await import('@shared/schema');

      // Validate input
      const validatedData = insertOrganizationSchema.parse({
        name,
        industry: industry || 'healthcare',
        billingEmail: billingEmail || req.user.claims.email
      });

      // Create the organization
      const [newOrg] = await db
        .insert(organizations)
        .values(validatedData)
        .returning();

      // Create membership for the creator as owner
      await db
        .insert(organizationMemberships)
        .values({
          userId,
          organizationId: newOrg.id,
          role: 'owner',
          accountType: 'owner',
          isBillingContact: true,
          status: 'active'
        });

      // Set as current organization if user doesn't have one
      const [user] = await db
        .select({ currentOrganizationId: users.currentOrganizationId })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!user.currentOrganizationId) {
        await db
          .update(users)
          .set({
            currentOrganizationId: newOrg.id,
            updatedAt: new Date()
          })
          .where(eq(users.id, userId));
      }

      res.json({
        success: true,
        organization: newOrg
      });
    } catch (error) {
      console.error("Error creating organization:", error);
      res.status(500).json({
        success: false,
        message: "Failed to create organization"
      });
    }
  });

  // Update an organization
  app.put('/api/organizations/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { id: organizationId } = req.params;
      const { name, industry, billingEmail } = req.body;

      // Import organizations tables
      const { organizations, organizationMemberships } = await import('@shared/schema');

      // Verify user has permission to update (must be owner or admin)
      const [membership] = await db
        .select()
        .from(organizationMemberships)
        .where(and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.status, 'active')
        ))
        .limit(1);

      if (!membership || !['owner', 'admin'].includes(membership.role)) {
        return res.status(403).json({
          success: false,
          message: "You don't have permission to update this organization"
        });
      }

      // Update the organization
      const updateData: any = {};
      if (name) updateData.name = name;
      if (industry) updateData.industry = industry;
      if (billingEmail) updateData.billingEmail = billingEmail;
      updateData.updatedAt = new Date();

      const [updated] = await db
        .update(organizations)
        .set(updateData)
        .where(eq(organizations.id, organizationId))
        .returning();

      res.json({
        success: true,
        organization: updated
      });
    } catch (error) {
      console.error("Error updating organization:", error);
      res.status(500).json({
        success: false,
        message: "Failed to update organization"
      });
    }
  });
}
