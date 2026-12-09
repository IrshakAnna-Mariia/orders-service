# Fena — Full-Stack Engineering Assessment

## 1. Introduction

The way software is developed is evolving. AI tools are becoming an increasingly important part of modern software engineering. However, engineers remain responsible for understanding business requirements, planning implementations, making technical decisions, reviewing solutions and ensuring their readiness for production.

The purpose of this assessment is to understand how you approach a feature throughout its development lifecycle, from initial business requirements to a solution that could be prepared for production.

We want this exercise to be as close as possible to a real-world engineering task rather than a traditional coding test.

Some requirements are intentionally incomplete. We are interested in your ability to conduct research, identify missing requirements, make reasonable assumptions and find appropriate solutions.

There is no single correct solution. What matters to us is how you approach the problem, make decisions and balance business requirements with technical considerations.

This exercise is designed to assess your independent engineering skills and does not reflect the level of guidance, support or collaboration you would receive when working at Fena.

## 2. Technology Stack

- **Backend:** Node.js and TypeScript.
- **Frontend:** React.
- **Database:** Your choice.
- **Additional technologies, libraries and tools:** Your choice.

## 3. General Guidelines

- The application must run locally.
- Actual deployment, hosting and cloud infrastructure provisioning are not required.
- No real third-party integrations are required.
- Visual design is not a priority. Focus on functionality, usability and a consistent experience across different devices and screen sizes.
- You are welcome to modify or extend the provided data structures where appropriate.
- Where business requirements are incomplete or unclear, make reasonable assumptions and briefly document them.
- Prioritise a reliable and maintainable solution over unnecessary complexity.

We do not expect you to build a perfect application or cover every possible scenario. Your ability to identify limitations, prioritise work and explain your decisions is also an important part of this assessment.

## 4. Use of AI Tools

We encourage you to use AI tools throughout this assessment. However, you should understand, review and be able to explain the resulting implementation and technical decisions.

If you use AI, please briefly describe how it supported your development process. Where possible, include a few representative examples of your interactions with AI, such as prompts, conversation excerpts or shared conversation links.

We are particularly interested in how you use AI to:

- Analyse business requirements and plan development.
- Conduct research and explore technical solutions.
- Implement functionality.
- Review, validate and improve the implementation.
- Identify and correct potential issues.

There is no need to provide your complete conversation history. Please do not include any sensitive or unrelated personal information.

Our goal is not to evaluate how much code was written by AI, but to understand how effectively you use AI as an engineering tool while maintaining ownership of the solution.

## 5. Infrastructure & Architecture

Although the application will run locally, we would like you to design your solution with a real production environment in mind.

When designing your solution, consider the following:

- The application may run across multiple instances in production.
- Different parts of the system may have different workloads and responsibilities.
- Some operations may need to be performed independently of incoming API requests.
- Multiple customers may interact with the application simultaneously.
- Application restarts and temporary component failures may occur.
- The application may need to handle increased workloads in the future.

You are expected to identify appropriate infrastructure components and understand their responsibilities within your architecture.

Infrastructure components such as message queues, scheduled jobs and background workers may be implemented locally or simulated. Where components are simulated, demonstrate their intended behaviour as part of your solution.

There is no requirement to use a specific infrastructure provider or follow a particular architectural pattern.

**We are not looking for a DevOps engineer, and we do not expect a perfect or fully production-ready implementation.**

What matters most to us is your understanding of technical processes, practical engineering decisions and common sense.

A simple, well-thought-out solution is preferable to a complex solution without clear justification.

## 6. Project Background

Imagine that you have joined an existing e-commerce project where another developer has already implemented customer and product management functionality.

Your responsibility is to design and implement the **Orders module**.

Existing customers and products are provided as initial data, which you can use to seed your database.

The existing customer and product data structures reflect some of the existing business rules. Take them into consideration when designing the Orders module.

Customer registration, authentication, access management, customer management and product management functionality are outside the scope of this assessment.

### 6.1. Existing Customer Data Structure

- **id:** string
- **name:** string
- **email:** string
- **deliveryCountry:** "GB" or "IE"
- **orderCurrency:** "GBP" or "EUR"
- **completedOrdersCount:** number
- **abandonedOrdersCount:** number
- **discountCoupons:** DiscountCoupon[]

**DiscountCoupon**

- **code:** string
- **expired:** boolean
- **discountPercentage:** number
- **category:** "furniture", "electronics" or null

### 6.2. Existing Product Data Structure

- **id:** string
- **name:** string
- **shortDescription:** string
- **inStock:** number
- **allowSellingWhenOutOfStock:** boolean
- **category:** "furniture", "electronics" or null
- **priceList:** PriceList

**PriceList**

- **gbpMinor:** number (optional)
- **eurMinor:** number (optional)

Product prices are stored in minor currency units and exclude VAT.

## 7. Business Requirements

Your Product Manager has provided the following initial requirements.

As in a real-world project, not every business rule or scenario has been defined in advance. Where necessary, use your judgement to make reasonable assumptions.

### 7.1. Order Creation

- Customers should be able to browse products and create orders containing one or more products in different quantities.
- Customers must provide their email address when creating an order.
- If a customer with the provided email address does not exist, the order cannot be created.
- Customers should be able to apply an eligible discount coupon to their order.
- Orders are currently supported in the United Kingdom and Ireland.
- For the purpose of this assessment, all products are subject to the standard VAT rate applicable in the order's delivery country.
- Customers should be able to review their order details, including products, quantities, discounts, taxes and the total amount payable.

### 7.2. Order Payments

- Customers should be able to simulate successful and unsuccessful payment attempts.
- If an order remains unpaid for 10 minutes after its creation, its payment status must automatically change to "expired".
- The expiration process must not depend on customer activity or whether the application is currently open in the customer's browser.
- No actual payment processing or payment provider integration is required.

### 7.3. Order Confirmation

- Following a successful payment, the customer should receive an order confirmation email containing the order details.
- Email processing must not delay payment completion.
- Email delivery failures must not affect the successful payment or order status.
- Consider how temporary email delivery failures could be handled without losing notifications.
- Actual email delivery is not required and may be simulated locally.

### 7.4. Refunds

- Customers should be able to request a full refund for a successfully paid order.
- Refund processing should be simulated locally.
- Partial refunds are outside the scope of this assessment.

### 7.5. Order Management

It should be possible to:

- View a list of previously created orders.
- View individual order details.
- View current order and payment statuses.
- Perform available order-related actions.

You are free to organise the application interface and user flows as you consider appropriate.

## 8. Deliverables

### 8.1. Source Code

Provide a link to your GitHub repository or repositories containing the application source code.

### 8.2. Setup Instructions

Provide clear instructions for configuring and running the application locally, including any required dependencies and initial data.

### 8.3. High-Level Architecture Diagram

Provide a high-level architecture diagram illustrating your proposed production architecture, including:

- Main application components and services.
- Infrastructure components.
- Responsibilities of individual components.
- Communication and data flows between components.

Your proposed production architecture may differ from your local implementation.

Briefly explain which components are implemented, which are simulated and which would need to be introduced before deploying the application to production.

### 8.4. Technical Decisions and Assumptions

Provide a brief explanation of:

- Your key technical and architectural decisions.
- The reasons behind your technology choices.
- Business assumptions made during development.
- Known limitations of your implementation.

### 8.5. Automated Tests

Provide automated tests covering the functionality and scenarios you consider most important.

We are more interested in your choice of test scenarios and testing approach than in achieving a particular test coverage percentage.

### 8.6. Production Readiness

Briefly describe what additional steps, changes or infrastructure would be required to deploy and operate your application in a real production environment.

You are not expected to perform these steps as part of the assessment.

### 8.7. AI-Assisted Development

If you used AI tools during the assessment, include a brief summary of how you used them and, where possible, a few representative examples of your interactions, as described in Section 4.

You may include this information in your README or provide it as a separate document.

**Please keep the documentation practical and concise.** We do not expect extensive technical documentation. A clear architecture diagram and a brief explanation of your decisions are sufficient.

Good luck, and we look forward to seeing your solution!
